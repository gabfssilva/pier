import { createServer } from 'node:net'
import { homedir } from 'node:os'
import type { Remote, RemoteState, RemoteStep, Remotes as RemotesData } from '@pier/protocol'
import { RemoteError } from '@pier/protocol'
import {
  type Cause,
  Context,
  Data,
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
import {
  CONNECT,
  isAlias,
  PI,
  PIER_INSTALL,
  PIER_UNPACK,
  PIER_VERSION,
  START,
  sshHosts,
  sshIncludes,
  sshOptions,
} from './ssh.ts'

/** A step of connecting a remote went wrong. */
class StepFailed extends Data.TaggedError('StepFailed')<{ readonly step: RemoteStep; readonly message: string }> {}

const Announcement = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
  version: Schema.optional(Schema.String),
})
const decodeAnnouncement = Schema.decodeUnknownOption(Schema.fromJsonString(Announcement))
const decodeSaved = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ aliases: Schema.Array(Schema.String) })),
)
const decodeVersion = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ version: Schema.String })))

/**
 * The machines pier reaches over SSH. Adding one installs or updates pi and the pier package there, starts its host, and
 * keeps an SSH tunnel to it open, reconnecting when it drops. Each remote's window talks to its host through the tunnel.
 */
export class Remotes extends Context.Service<
  Remotes,
  {
    readonly watch: Stream.Stream<RemotesData>
    add(alias: string): Effect.Effect<void, RemoteError>
    remove(alias: string): Effect.Effect<void, RemoteError>
  }
>()('pier/Remotes') {
  static readonly layer = Layer.effect(
    Remotes,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const http = yield* HttpClient.HttpClient
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const scope = yield* Effect.scope
      const file = path.join(paths.home, 'remotes.json')
      const configFile = paths.sshConfig ?? path.join(homedir(), '.ssh', 'config')
      const options = sshOptions(paths.sshConfig)
      const provide = Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner)

      const state = yield* SubscriptionRef.make<RemotesData>({ hosts: [], remotes: [] })
      const fibers = yield* Ref.make<ReadonlyMap<string, Fiber.Fiber<unknown, unknown>>>(new Map())

      /** The aliases of the SSH config and the files it includes. */
      const readHosts = (config: string, depth: number): Effect.Effect<readonly string[]> =>
        Effect.gen(function* () {
          const text = yield* fs.readFileString(config).pipe(Effect.orElseSucceed(() => ''))
          if (depth > 4) return sshHosts(text)
          const included = yield* Effect.forEach(sshIncludes(text), (pattern) =>
            expand(pattern).pipe(
              Effect.flatMap((files) => Effect.forEach(files, (each) => readHosts(each, depth + 1))),
            ),
          )
          return [...sshHosts(text), ...included.flat(2)]
        })

      // ssh reads relative Include paths from ~/.ssh and allows a `*` in their last part.
      const expand = (pattern: string) =>
        Effect.gen(function* () {
          const absolute = pattern.startsWith('~/')
            ? path.join(homedir(), pattern.slice(2))
            : path.isAbsolute(pattern)
              ? pattern
              : path.join(homedir(), '.ssh', pattern)
          const base = path.basename(absolute)
          if (!base.includes('*')) return [absolute]
          const dir = path.dirname(absolute)
          const match = new RegExp(`^${base.split('*').map(escapeRegExp).join('.*')}$`)
          const entries = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed(() => []))
          return entries.filter((entry) => match.test(entry)).map((entry) => path.join(dir, entry))
        })

      const refreshHosts = Effect.gen(function* () {
        const hosts = [...new Set(yield* readHosts(configFile, 0))]
        yield* SubscriptionRef.update(state, (current) => ({ ...current, hosts }))
      })

      const setState = (alias: string, next: RemoteState) =>
        SubscriptionRef.update(state, (current) => ({
          ...current,
          remotes: current.remotes.map((remote): Remote => (remote.alias === alias ? { alias, state: next } : remote)),
        }))

      const persist = Effect.gen(function* () {
        const { remotes } = yield* SubscriptionRef.get(state)
        yield* fs.makeDirectory(paths.home, { recursive: true })
        yield* fs.writeFileString(file, JSON.stringify({ aliases: remotes.map((remote) => remote.alias) }))
      }).pipe(Effect.mapError((cause) => new RemoteError({ message: `Could not save ${file}: ${cause.message}` })))

      /** Runs `script` on the remote with `sh -s`, or `command` with `stdin`; fails `step` with ssh's or the script's reason. */
      const ssh = (
        step: RemoteStep,
        alias: string,
        input: { readonly script: string } | { readonly command: string; readonly stdin: Uint8Array },
      ) =>
        run('ssh', [...options, alias, 'script' in input ? 'sh -s' : input.command], {
          stdin: 'script' in input ? input.script : input.stdin,
        }).pipe(
          provide,
          Effect.mapError((cause) => new StepFailed({ step, message: cause.message })),
          Effect.flatMap((output) =>
            output.code === 0
              ? Effect.succeed(lastLine(output.stdout))
              : Effect.fail(
                  new StepFailed({
                    step,
                    message: lastLine(output.stderr) || `ssh ${alias} exited with ${output.code}`,
                  }),
                ),
          ),
        )

      /** Reaches the machine, then installs or updates pi and the pier package there. */
      const setup = Effect.fn('Remotes.setup')(function* (alias: string) {
        yield* setState(alias, { _tag: 'Connecting', step: 'connect' })
        const system = yield* ssh('connect', alias, { script: CONNECT }).pipe(
          Effect.timeout('30 seconds'),
          timedOut('connect'),
        )
        if (!/^(Linux|Darwin) /.test(system)) {
          return yield* new StepFailed({ step: 'connect', message: `pier runs on Linux and macOS, not ${system}.` })
        }

        yield* setState(alias, { _tag: 'Connecting', step: 'pi' })
        yield* ssh('pi', alias, { script: PI }).pipe(Effect.timeout('15 minutes'), timedOut('pi'))

        yield* setState(alias, { _tag: 'Connecting', step: 'pier' })
        const local = yield* fs.readFileString(path.join(paths.packageDir, 'package.json')).pipe(
          Effect.map(decodeVersion),
          Effect.flatMap(Effect.fromOption),
          Effect.mapError(
            () => new StepFailed({ step: 'pier', message: `${paths.packageDir} is not a pier package.` }),
          ),
        )
        const there = yield* ssh('pier', alias, { script: PIER_VERSION })
        if (there === local.version) return
        const tarball = path.join(paths.home, 'remote', `pier-${local.version}.tgz`)
        yield* fs.makeDirectory(path.dirname(tarball), { recursive: true }).pipe(Effect.orDie)
        const packed = yield* run('tar', ['-czf', tarball, '-C', paths.packageDir, 'package.json', 'dist']).pipe(
          provide,
          Effect.orDie,
        )
        if (packed.code !== 0) return yield* new StepFailed({ step: 'pier', message: lastLine(packed.stderr) })
        const bytes = yield* fs.readFile(tarball).pipe(Effect.orDie)
        yield* ssh('pier', alias, { command: PIER_UNPACK, stdin: bytes }).pipe(
          Effect.timeout('5 minutes'),
          timedOut('pier'),
        )
        yield* ssh('pier', alias, { script: PIER_INSTALL }).pipe(Effect.timeout('5 minutes'), timedOut('pier'))
      })

      /**
       * Starts the remote's host, opens the tunnel and reports it connected until the tunnel closes or the host stops
       * answering through it. Ends when it drops; fails when it can't connect.
       */
      const serve = Effect.fn('Remotes.serve')(function* (alias: string, port: Ref.Ref<number | null>) {
        yield* setState(alias, { _tag: 'Connecting', step: 'start' })
        const announced = yield* ssh('start', alias, { script: START }).pipe(
          Effect.timeout('2 minutes'),
          timedOut('start'),
        )
        const host = yield* Effect.fromOption(decodeAnnouncement(announced)).pipe(
          Effect.mapError(() => new StepFailed({ step: 'start', message: `The host there answered: ${announced}` })),
        )
        const remotePort = new URL(host.url).port || '80'

        yield* setState(alias, { _tag: 'Connecting', step: 'tunnel' })
        const local = (yield* Ref.get(port)) ?? (yield* freePort)
        yield* Ref.set(port, local)
        const url = `http://127.0.0.1:${local}`
        yield* Effect.scoped(
          Effect.gen(function* () {
            const tunnel = yield* spawner
              .spawn(
                ChildProcess.make('ssh', [
                  ...options,
                  '-N',
                  '-o',
                  'ExitOnForwardFailure=yes',
                  '-L',
                  `127.0.0.1:${local}:127.0.0.1:${remotePort}`,
                  alias,
                ]),
              )
              .pipe(Effect.mapError((cause) => new StepFailed({ step: 'tunnel', message: cause.message })))
            const stderr = yield* tunnel.stderr.pipe(Stream.decodeText(), Stream.mkString, Effect.forkScoped)
            const closed = tunnel.exitCode.pipe(
              Effect.orElseSucceed(() => -1),
              Effect.andThen(Fiber.join(stderr).pipe(Effect.orElseSucceed(() => ''))),
              Effect.flatMap((output) =>
                Effect.fail(new StepFailed({ step: 'tunnel', message: lastLine(output) || 'The tunnel closed.' })),
              ),
            )
            const answers = healthy(`${url}/health`)
            // The forward is up once the host answers through it; a tunnel that closes first says why.
            yield* answers.pipe(
              Effect.flatMap((ok) => (ok ? Effect.void : Effect.fail('down'))),
              Effect.retry({ schedule: Schedule.spaced('250 millis'), times: 60 }),
              Effect.mapError(
                () => new StepFailed({ step: 'tunnel', message: 'The host did not answer through the tunnel.' }),
              ),
              Effect.raceFirst(closed),
            )
            yield* setState(alias, {
              _tag: 'Connected',
              url,
              token: host.token,
              version: host.version ?? 'unknown',
            })
            // Connected until the tunnel closes or the host misses two health checks in a row.
            const misses = yield* Ref.make(0)
            const watching = answers.pipe(
              Effect.flatMap((ok) => Ref.updateAndGet(misses, (count) => (ok ? 0 : count + 1))),
              Effect.repeat({ schedule: Schedule.spaced('5 seconds'), until: (count) => count >= 2 }),
              Effect.asVoid,
            )
            yield* Effect.raceFirst(watching, closed.pipe(Effect.ignore))
          }),
        )
      })

      const healthy = (url: string) =>
        http.get(url).pipe(
          Effect.map((response) => response.status === 200),
          Effect.timeout('3 seconds'),
          Effect.orElseSucceed(() => false),
        )

      const fail = (alias: string, failure: StepFailed) =>
        setState(alias, { _tag: 'Failed', step: failure.step, message: failure.message })

      /** Sets the remote up, then keeps it connected; a failed attempt waits before the next. */
      const keep = (alias: string) =>
        Effect.gen(function* () {
          const port = yield* Ref.make<number | null>(null)
          yield* setup(alias).pipe(
            Effect.catchTag('StepFailed', (failure) => fail(alias, failure).pipe(Effect.andThen(Effect.fail(failure)))),
            Effect.retry(Schedule.spaced('30 seconds')),
          )
          return yield* serve(alias, port).pipe(
            Effect.catchTag('StepFailed', (failure) =>
              fail(alias, failure).pipe(Effect.andThen(Effect.sleep('10 seconds'))),
            ),
            Effect.forever,
          )
        })

      const connect = Effect.fn('Remotes.connect')(function* (alias: string) {
        const previous = (yield* Ref.get(fibers)).get(alias)
        if (previous !== undefined) yield* Fiber.interrupt(previous)
        const joining: Remote = { alias, state: { _tag: 'Connecting', step: 'connect' } }
        yield* SubscriptionRef.update(state, (current) => ({
          ...current,
          remotes: current.remotes.some((remote) => remote.alias === alias)
            ? current.remotes
            : [...current.remotes, joining],
        }))
        const fiber = yield* keep(alias).pipe(Effect.forkIn(scope))
        yield* Ref.update(fibers, (map) => new Map([...map, [alias, fiber]]))
      })

      const add = Effect.fn('Remotes.add')(function* (alias: string) {
        if (!isAlias(alias)) return yield* new RemoteError({ message: `${alias} is not an SSH host alias.` })
        yield* connect(alias)
        yield* persist
      })

      const remove = Effect.fn('Remotes.remove')(function* (alias: string) {
        const fiber = (yield* Ref.get(fibers)).get(alias)
        if (fiber !== undefined) yield* Fiber.interrupt(fiber)
        yield* Ref.update(fibers, (map) => new Map([...map].filter(([key]) => key !== alias)))
        yield* SubscriptionRef.update(state, (current) => ({
          ...current,
          remotes: current.remotes.filter((remote) => remote.alias !== alias),
        }))
        yield* persist
      })

      // The remotes added before reconnect when the host starts.
      yield* refreshHosts
      const saved = yield* fs.readFileString(file).pipe(Effect.option)
      const aliases = Option.match(Option.flatMap(saved, decodeSaved), { onNone: () => [], onSome: (s) => s.aliases })
      yield* Effect.forEach(aliases.filter(isAlias), connect, { discard: true })

      return Remotes.of({
        watch: Stream.unwrap(refreshHosts.pipe(Effect.as(SubscriptionRef.changes(state)))).pipe(
          Stream.map((current) => ({
            hosts: current.hosts.filter((alias) => !current.remotes.some((remote) => remote.alias === alias)),
            remotes: current.remotes,
          })),
        ),
        add,
        remove,
      })
    }),
  )
}

const timedOut =
  (step: RemoteStep) =>
  <A, E, R>(effect: Effect.Effect<A, E | Cause.TimeoutError, R>) =>
    effect.pipe(
      Effect.catchTag('TimeoutError', () => Effect.fail(new StepFailed({ step, message: `${step} took too long.` }))),
    )

/** A port on loopback nobody listens on now. */
const freePort = Effect.callback<number>((resume) => {
  const server = createServer()
  server.listen(0, '127.0.0.1', () => {
    const address = server.address()
    const port = typeof address === 'object' && address !== null ? address.port : 0
    server.close(() => resume(Effect.succeed(port)))
  })
})

function escapeRegExp(text: string): string {
  return text.replace(/[.+?^${}()|[\]\\]/g, '\\$&')
}
