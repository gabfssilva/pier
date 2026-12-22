import { homedir } from 'node:os'
import type { UpdateOptions, UpdateRun, Updates as UpdatesData } from '@pier/protocol'
import { isNewer, UpdateError, UpdateNotice, UpdateOptions as UpdateOptionsSchema } from '@pier/protocol'
import {
  Clock,
  Context,
  Effect,
  Fiber,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schedule,
  Schema,
  Stream,
  SubscriptionRef,
} from 'effect'
import { HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { lastLine, run } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import { Lifetime } from '../Lifetime.ts'
import { installApp } from './PierApp.ts'
import {
  advance,
  ended,
  managedPhase,
  nextNotice,
  noticeKey,
  pierBlocked,
  pierSource,
  type StepName,
  startedRun,
} from './plan.ts'
import { macArch, PACKAGE_NAME, RELEASES_URL } from './release.ts'
import { pierVersion } from './version.ts'

/**
 * Keeps pi and pier current. pi updates itself in place with `pi update`; new threads start on the new pi while running
 * ones finish on theirs, and when the new pi can't load pier's extension, pi is pointed back at the release it kept.
 * pier updates its pi package, installs the matching pier.app, and restarts the host once no thread is working.
 */
export class Updates extends Context.Service<
  Updates,
  {
    readonly watch: Stream.Stream<UpdatesData>
    readonly check: Effect.Effect<void>
    readonly updatePi: Effect.Effect<void, UpdateError>
    readonly updatePier: Effect.Effect<void, UpdateError>
    setOptions(options: UpdateOptions): Effect.Effect<void, UpdateError>
    readonly see: Effect.Effect<void, UpdateError>
  }
>()('pier/Updates') {
  static readonly layer = Layer.effect(
    Updates,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const lifetime = yield* Lifetime
      const scope = yield* Effect.scope
      const services = Effect.provide(
        Layer.mergeAll(
          Layer.succeed(FileSystem.FileSystem, fs),
          Layer.succeed(Path.Path, path),
          Layer.succeed(HttpClient.HttpClient, http),
          Layer.succeed(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Layer.succeed(HostPaths, paths),
        ),
      )

      const file = path.join(paths.home, 'updates.json')
      const saved = Option.getOrElse(
        Option.flatMap(yield* fs.readFileString(file).pipe(Effect.option), decodeSaved),
        () => ({ options: { packages: false, catalog: false }, notice: null, seen: null }),
      )
      const seen = yield* Ref.make(saved.seen)
      const managed = yield* managedRoot(paths.pi)
      const piNow = yield* piVersion(paths.pi)
      const pierNow = yield* pierVersion
      const source = yield* pierSourceOf(paths)

      const state = yield* SubscriptionRef.make<UpdatesData>({
        pi: {
          version: piNow,
          latest: null,
          run: null,
          finishing: [],
          fallback: yield* fallbackOf(managed, piNow),
          blocked: null,
        },
        pier: {
          version: pierNow,
          latest: null,
          run: null,
          blocked: pierBlocked(source, path.join(paths.home, 'package')),
        },
        options: saved.options,
        notice: nextNotice(saved.notice, { pi: piNow, pier: pierNow, pierLatest: null }, saved.seen),
      })

      const persist = Effect.gen(function* () {
        const current = yield* SubscriptionRef.get(state)
        yield* fs.makeDirectory(paths.home, { recursive: true })
        yield* fs.writeFileString(
          file,
          JSON.stringify({ options: current.options, notice: current.notice, seen: yield* Ref.get(seen) }),
        )
      }).pipe(Effect.mapError((cause) => new UpdateError({ message: `Could not save ${file}: ${cause.message}` })))

      const setRun = (product: 'pi' | 'pier', next: (run: UpdateRun) => UpdateRun) =>
        SubscriptionRef.update(state, (current): UpdatesData => {
          const previous = current[product].run
          if (previous === null) return current
          return product === 'pi'
            ? { ...current, pi: { ...current.pi, run: next(previous) } }
            : { ...current, pier: { ...current.pier, run: next(previous) } }
        })

      /** Starts a run of `product` and returns how to move it along. */
      const track = Effect.fn('Updates.track')(function* (product: 'pi' | 'pier', run: UpdateRun) {
        const startedAt = yield* Clock.currentTimeMillis
        const began = yield* Ref.make<ReadonlyMap<StepName, number>>(new Map([['check', startedAt]]))
        yield* SubscriptionRef.update(state, (current) =>
          product === 'pi'
            ? { ...current, pi: { ...current.pi, run } }
            : { ...current, pier: { ...current.pier, run } },
        )
        return {
          retarget: (to: string, target: string) => setRun(product, (current) => ({ ...current, to, target })),
          step: Effect.fn('Updates.step')(function* (step: StepName, progress: number | null = null) {
            const current = (yield* SubscriptionRef.get(state))[product].run?.steps[step]
            if (current?.state === 'live' && current.progress === progress) return
            const now = yield* Clock.currentTimeMillis
            const times = yield* Ref.updateAndGet(began, (map) =>
              map.has(step) ? map : new Map([...map, [step, now]]),
            )
            yield* setRun(product, (current) => advance(current, step, progress, now, times))
          }),
          done: Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            const times = yield* Ref.get(began)
            yield* setRun(product, (current) =>
              ended(current, { _tag: 'Installed', took: now - startedAt }, now, times),
            )
          }),
          failed: Effect.fn('Updates.failed')(function* (message: string) {
            const now = yield* Clock.currentTimeMillis
            const times = yield* Ref.get(began)
            yield* setRun(product, (current) => ended(current, { _tag: 'Failed', message }, now, times))
          }),
        }
      })

      const latestPi = http.get('https://pi.dev/api/latest-version').pipe(
        Effect.flatMap((response) => response.json),
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.Struct({ version: Schema.String }))),
        Effect.map((latest) => latest.version),
        Effect.timeout('15 seconds'),
        Effect.orElseSucceed(() => null),
      )

      const latestPier = Effect.gen(function* () {
        const registry = (process.env.npm_config_registry ?? 'https://registry.npmjs.org').replace(/\/+$/, '')
        const response = yield* http.get(`${registry}/${PACKAGE_NAME.replace('/', '%2F')}`)
        const packument = yield* response.json.pipe(Effect.flatMap(decodePackument))
        return packument['dist-tags'].latest
      }).pipe(
        Effect.timeout('15 seconds'),
        Effect.orElseSucceed(() => null),
      )

      const check = Effect.gen(function* () {
        const { pier } = yield* SubscriptionRef.get(state)
        const [pi, pierLatest] = yield* Effect.all(
          [
            process.env.PI_OFFLINE ? Effect.succeed(null) : latestPi,
            pier.blocked === null ? latestPier : Effect.succeed(null),
          ],
          { concurrency: 2 },
        )
        const remembered = yield* Ref.get(seen)
        yield* SubscriptionRef.update(state, (current) => {
          const latest = pierLatest ?? current.pier.latest
          return {
            ...current,
            pi: { ...current.pi, latest: pi ?? current.pi.latest },
            pier: { ...current.pier, latest },
            notice: nextNotice(
              current.notice,
              { pi: current.pi.version, pier: current.pier.version, pierLatest: latest },
              remembered,
            ),
          }
        })
        yield* persist.pipe(Effect.ignore)
      })

      const updatePierRun = Effect.gen(function* () {
        const { pier } = yield* SubscriptionRef.get(state)
        const from = pier.version
        const arch = macArch(process.arch)
        const app = path.join(process.env.PIER_APPS_DIR ?? path.join(homedir(), 'Applications'), 'pier.app')
        const target = process.platform === 'darwin' && arch !== null ? app.replace(homedir(), '~') : paths.packageDir
        const run_ = yield* track('pier', startedRun(from, pier.latest ?? from, target))

        // A pi update with "Also update packages" may have moved the package already; the app follows it.
        const onDisk = yield* pierVersion
        const to = isNewer(onDisk, from) ? onDisk : yield* latestPier
        if (to === null) return yield* run_.failed('Could not reach the registry to look for a newer pier.')
        yield* run_.retarget(to, target)
        if (!isNewer(to, from)) return yield* run_.failed(`pier ${from} is the newest.`)

        yield* run_.step('download')
        if (onDisk !== to) {
          // Pinning the version keeps `pi update --extensions` from moving pier without its app.
          const installed = yield* run(paths.pi, ['install', `npm:${PACKAGE_NAME}@${to}`]).pipe(Effect.option)
          if (Option.isNone(installed) || installed.value.code !== 0) {
            const reason = Option.match(installed, { onNone: () => '', onSome: ({ stderr }) => lastLine(stderr) })
            return yield* run_.failed(reason || `pi could not install pier ${to}.`)
          }
        }
        if (process.platform === 'darwin' && arch !== null) {
          const failure = yield* installApp({
            version: to,
            arch,
            app,
            work: path.join(paths.home, 'updates'),
            releasesUrl: process.env.PIER_RELEASES_URL ?? RELEASES_URL,
            onProgress: (progress) => {
              switch (progress._tag) {
                case 'Downloading':
                  return run_.step('download', progress.fraction)
                case 'Verifying':
                  return run_.step('verify')
                case 'Installing':
                  return run_.step('install')
              }
            },
          }).pipe(
            Effect.as(null),
            Effect.catchTag('AppInstallError', (error) => Effect.succeed(error.message)),
          )
          if (failure !== null) return yield* run_.failed(failure)
        } else {
          yield* run_.step('install')
        }
        yield* run_.done
        yield* SubscriptionRef.update(
          state,
          (current): UpdatesData => ({
            ...current,
            notice: { _tag: 'PierReady', version: to },
          }),
        )
        yield* persist.pipe(Effect.ignore)
        yield* lifetime.restart('idle')
      }).pipe(services)

      const updatePiRun = Effect.gen(function* () {
        const { pi, pier, options } = yield* SubscriptionRef.get(state)
        const from = pi.version
        const target = (version: string) => (Option.isSome(managed) ? `releases/${version}` : paths.pi)
        const run_ = yield* track('pi', startedRun(from, pi.latest ?? from, target(pi.latest ?? from)))

        const to = yield* latestPi
        if (to === null) return yield* run_.failed('Could not reach pi.dev to look for a newer pi.')
        yield* run_.retarget(to, target(to))
        yield* SubscriptionRef.update(state, (current) => ({ ...current, pi: { ...current.pi, latest: to } }))
        if (!isNewer(to, from)) return yield* run_.failed(`pi ${from} is the newest.`)
        yield* run_.step('download')

        // pi's managed install stages the release, smoke-tests it and moves it into place; its files tell the step.
        const watcher = yield* Option.match(managed, {
          onNone: () => Effect.never,
          onSome: (root) =>
            managedSnapshot(root, to).pipe(
              Effect.flatMap((snapshot) => {
                const phase = managedPhase(snapshot)
                return run_.step(phase.step, phase.progress)
              }),
              Effect.repeat(Schedule.spaced('300 millis')),
            ),
        }).pipe(Effect.forkChild)
        const updated = yield* run(paths.pi, ['update', 'self']).pipe(Effect.option)
        yield* Fiber.interrupt(watcher)
        if (Option.isNone(updated) || updated.value.code !== 0) {
          const reason = Option.match(updated, {
            onNone: () => '',
            onSome: ({ stderr, stdout }) => lastLine(stderr) || lastLine(stdout),
          })
          return yield* run_.failed(reason || 'pi update did not finish.')
        }
        if (Option.isNone(managed)) yield* run_.step('verify')

        yield* run_.step('install')
        const installed = yield* piVersion(paths.pi)
        if (installed !== to) return yield* run_.failed(`pi reports ${installed} after the update, not ${to}.`)
        if (!(yield* loadsPier(paths))) {
          if (Option.isSome(managed)) yield* activate(managed.value, from)
          return yield* run_.failed(`pi ${to} could not load pier's extension, so pi stays on ${from}.`)
        }
        const finishing = yield* lifetime.working
        for (const extra of [options.packages ? '--extensions' : null, options.catalog ? '--models' : null]) {
          if (extra === null) continue
          const result = yield* run(paths.pi, ['update', extra]).pipe(Effect.option)
          if (Option.isNone(result) || result.value.code !== 0) yield* Effect.logWarning(`pi update ${extra} failed`)
        }
        yield* run_.done
        const fallback = yield* fallbackOf(managed, to)
        yield* SubscriptionRef.update(
          state,
          (current): UpdatesData => ({
            ...current,
            pi: { ...current.pi, version: to, finishing, fallback },
            notice: { _tag: 'PiReady', version: to },
          }),
        )
        yield* persist.pipe(Effect.ignore)
        if (options.packages && pier.blocked === null && (yield* pierVersion) !== pier.version) yield* updatePierRun
      }).pipe(services)

      const start = Effect.fn('Updates.start')(function* (product: 'pi' | 'pier', work: Effect.Effect<void, unknown>) {
        const current = yield* SubscriptionRef.get(state)
        const { blocked, run } = current[product]
        if (blocked !== null) return yield* new UpdateError({ message: blocked })
        if (run?.outcome._tag === 'Running')
          return yield* new UpdateError({ message: `${product} is already updating.` })
        yield* work.pipe(
          Effect.catchCause((cause) => Effect.logError(`The ${product} update stopped`, cause)),
          Effect.forkIn(scope),
        )
      })

      const setOptions = Effect.fn('Updates.setOptions')(function* (options: UpdateOptions) {
        yield* SubscriptionRef.update(state, (current) => ({ ...current, options }))
        yield* persist
      })

      const see = Effect.gen(function* () {
        const { notice } = yield* SubscriptionRef.get(state)
        if (notice === null) return
        yield* Ref.set(seen, noticeKey(notice))
        yield* SubscriptionRef.update(state, (current) => ({ ...current, notice: null }))
        yield* persist
      })

      // A host launched from the pi package keeps pi current by itself; a development host only reports a newer pi,
      // so it never updates the pi it borrows.
      const automatic = process.env.PIER_PACKAGE_DIR !== undefined
      yield* check.pipe(
        Effect.andThen(
          Effect.gen(function* () {
            const { pi } = yield* SubscriptionRef.get(state)
            if (automatic && pi.latest !== null && isNewer(pi.latest, pi.version)) {
              yield* start('pi', updatePiRun).pipe(Effect.ignore)
            }
          }),
        ),
        Effect.delay('5 seconds'),
        Effect.repeat(Schedule.spaced('6 hours')),
        Effect.forkIn(scope),
      )

      return Updates.of({
        watch: SubscriptionRef.changes(state),
        check,
        updatePi: start('pi', updatePiRun),
        updatePier: start('pier', updatePierRun),
        setOptions,
        see,
      })
    }),
  )
}

const Saved = Schema.Struct({
  options: UpdateOptionsSchema,
  notice: Schema.NullOr(UpdateNotice),
  seen: Schema.NullOr(Schema.String),
})

const decodeSaved = Schema.decodeUnknownOption(Schema.fromJsonString(Saved))

const decodePackument = Schema.decodeUnknownEffect(
  Schema.Struct({ 'dist-tags': Schema.Struct({ latest: Schema.String }) }),
)

const decodePiSettings = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      packages: Schema.optional(Schema.Array(Schema.Union([Schema.String, Schema.Struct({ source: Schema.String })]))),
    }),
  ),
)

const decodeLock = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ packages: Schema.Record(Schema.String, Schema.Unknown) })),
)

const piVersion = Effect.fn('piVersion')(function* (pi: string) {
  const result = yield* run(pi, ['--version']).pipe(Effect.option)
  return Option.match(result, {
    onNone: () => 'unknown',
    onSome: ({ code, stdout }) => (code === 0 ? stdout.trim() : 'unknown'),
  })
})

/** pi's managed install folder, when `pi` is its launcher (`<agent>/bin/pi` beside `<agent>/install`). */
const managedRoot = Effect.fn('managedRoot')(function* (pi: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = path.join(path.dirname(path.dirname(pi)), 'install')
  const marked = yield* fs.exists(path.join(root, 'managed-install.json')).pipe(Effect.orElseSucceed(() => false))
  return marked ? Option.some(root) : Option.none<string>()
})

/** The newest release older than `current` that pi's managed install keeps. */
const fallbackOf = Effect.fn('fallbackOf')(function* (managed: Option.Option<string>, current: string) {
  if (Option.isNone(managed)) return null
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const releases = yield* fs.readDirectory(path.join(managed.value, 'releases')).pipe(Effect.orElseSucceed(() => []))
  const older = releases.filter((version) => isNewer(current, version)).toSorted((a, b) => (isNewer(a, b) ? -1 : 1))
  const version = older[0]
  return version === undefined ? null : { version, target: `releases/${version}` }
})

/** How far `pi update` has come in the managed install at `root`, updating to `version`. */
const managedSnapshot = Effect.fn('managedSnapshot')(function* (root: string, version: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const released = yield* fs.exists(path.join(root, 'releases', version)).pipe(Effect.orElseSucceed(() => false))
  const staging = path.join(root, 'staging')
  const stages = yield* fs.readDirectory(staging).pipe(Effect.orElseSucceed(() => []))
  const stage = stages.find((entry) => entry.startsWith('update-'))
  if (stage === undefined) return { unpacked: null, locked: null, stagedBin: false, released }
  const dir = path.join(staging, stage)
  const lock = yield* fs.readFileString(path.join(dir, 'package-lock.json')).pipe(Effect.option)
  const locked = Option.match(Option.flatMap(lock, decodeLock), {
    onNone: () => null,
    onSome: ({ packages }) =>
      Object.keys(packages).filter((key) => /^node_modules\/(@[^/]+\/)?[^/]+$/.test(key)).length,
  })
  const modules = path.join(dir, 'node_modules')
  const top = yield* fs.readDirectory(modules).pipe(Effect.orElseSucceed(() => []))
  const scoped = yield* Effect.forEach(
    top.filter((entry) => entry.startsWith('@')),
    (scope) => fs.readDirectory(path.join(modules, scope)).pipe(Effect.orElseSucceed(() => [])),
    { concurrency: 4 },
  )
  const unpacked = top.filter((entry) => !entry.startsWith('@') && !entry.startsWith('.')).length + scoped.flat().length
  const stagedBin = yield* fs.exists(path.join(modules, '.bin', 'pi')).pipe(Effect.orElseSucceed(() => false))
  return { unpacked, locked, stagedBin, released }
})

/** Points pi's managed install back at `version`, as pi's own updater documents for a rollback. */
const activate = Effect.fn('activate')(
  function* (root: string, version: string) {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const next = path.join(root, `current-version.pier-${process.pid}`)
    yield* fs.writeFileString(next, `${version}\n`)
    yield* fs.rename(next, path.join(root, 'current-version'))
  },
  (effect) => Effect.ignore(effect),
)

/** How pier is installed in pi, from pi's settings. */
const pierSourceOf = Effect.fn('pierSourceOf')(function* (paths: HostPaths['Service']) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(paths.agentDir, 'settings.json')).pipe(Effect.option)
  const entries = Option.match(Option.flatMap(text, decodePiSettings), {
    onNone: () => [],
    onSome: ({ packages = [] }) => packages.map((entry) => (typeof entry === 'string' ? entry : entry.source)),
  })
  return pierSource(entries, (entry) => path.resolve(paths.agentDir, entry), path.resolve(paths.packageDir))
})

/** Whether the installed pi starts in RPC mode with pier's extension and answers, as every thread needs it to. */
const loadsPier = Effect.fn('loadsPier')(function* (paths: HostPaths['Service']) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(paths.pi, ['--mode', 'rpc', '--no-session', '-e', paths.extension], {
          env: { PIER_HOME: paths.home },
          extendEnv: true,
        }),
      )
      yield* Stream.make(new TextEncoder().encode('{"type":"get_state","id":"pier-check"}\n')).pipe(
        Stream.run(handle.stdin),
        Effect.forkScoped,
      )
      return yield* handle.stdout.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.filter((line) => line.includes('"id":"pier-check"')),
        Stream.runHead,
        Effect.map(Option.exists((line) => line.includes('"success":true'))),
      )
    }),
  ).pipe(
    Effect.timeout('30 seconds'),
    Effect.orElseSucceed(() => false),
  )
})
