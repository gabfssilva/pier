import type { ToolSetup } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, Fiber, FileSystem, Stream, SynchronizedRef } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { runText } from './process.ts'

/** AXe's Homebrew formula, from a tap Homebrew does not trust by default. */
export const AXE_FORMULA = 'cameroncooke/axe/axe'

/** Homebrew's own installer, which the Preview tab shows on a Mac without Homebrew. */
export const HOMEBREW_INSTALL =
  '/bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'

export type Axe = Effect.Success<ReturnType<typeof makeAxe>>

/**
 * AXe, which taps, types and reads iOS simulators. AXe and Homebrew are looked up in `folders` (see `toolFolders`);
 * `report` hears what the Preview tab offers while AXe is missing.
 */
export const makeAxe = Effect.fn('makeAxe')(function* (
  folders: readonly string[],
  report: (setup: ToolSetup | null) => Effect.Effect<void>,
) {
  const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>()
  const fs = yield* FileSystem.FileSystem
  const scope = yield* Effect.scope
  const setup = yield* SynchronizedRef.make<ToolSetup | null>(null)
  const installing = yield* SynchronizedRef.make<Fiber.Fiber<string, PreviewError> | null>(null)

  const show = (next: ToolSetup | null) => SynchronizedRef.set(setup, next).pipe(Effect.andThen(report(next)))

  const lookup = Effect.fnUntraced(function* (name: string) {
    for (const folder of folders) {
      const candidate = `${folder}/${name}`
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return null
  })

  /**
   * AXe's path, looked up each time so an install outside pier counts at once. While it is missing, the tab offers to
   * install it; an install in progress or a failed one stays on the tab until AXe appears.
   */
  const locate = Effect.gen(function* () {
    const path = yield* lookup('axe')
    const current = yield* SynchronizedRef.get(setup)
    if (path !== null) {
      if (current !== null) yield* show(null)
      return path
    }
    if (current?._tag !== 'Installing' && current?._tag !== 'Failed') {
      yield* show(
        (yield* lookup('brew')) === null
          ? { _tag: 'Manual', tool: 'AXe', command: HOMEBREW_INSTALL }
          : { _tag: 'Installable', tool: 'AXe' },
      )
    }
    return null
  })

  const job = Effect.gen(function* () {
    const existing = yield* lookup('axe')
    if (existing !== null) return existing
    const brew = yield* lookup('brew')
    if (brew === null) {
      yield* show({ _tag: 'Manual', tool: 'AXe', command: HOMEBREW_INSTALL })
      return yield* new PreviewError({ message: 'Homebrew is not installed.' })
    }
    const step = (text: string) => show({ _tag: 'Installing', tool: 'AXe', step: text })
    return yield* Effect.gen(function* () {
      yield* step('Starting')
      // An older Homebrew has no `trust` and loads any tap.
      yield* runText('', brew, ['trust', '--formula', AXE_FORMULA]).pipe(Effect.ignore)
      yield* brewInstall(brew, step)
      const path = yield* lookup('axe')
      if (path === null) return yield* new PreviewError({ message: 'Homebrew installed AXe, but pier cannot find it.' })
      yield* show(null)
      return path
    }).pipe(Effect.tapError((error) => show({ _tag: 'Failed', tool: 'AXe', message: error.message })))
  }).pipe(Effect.ensuring(SynchronizedRef.set(installing, null)), Effect.provideContext(services))

  return {
    /** Tells the tab whether AXe is missing. */
    check: Effect.asVoid(locate),
    /** AXe's path; while it is missing, the failure tells pi so. */
    path: Effect.flatMap(locate, (path) =>
      path === null
        ? Effect.fail(
            new PreviewError({
              message: 'Tapping, typing and reading the simulator need AXe, which the Preview tab installs.',
            }),
          )
        : Effect.succeed(path),
    ),
    /** Installs AXe with Homebrew, or joins the install already running. */
    install: Effect.flatMap(
      SynchronizedRef.modifyEffect(installing, (current) =>
        current === null
          ? Effect.map(Effect.forkIn(job, scope), (fiber) => [fiber, fiber] as const)
          : Effect.succeed([current, current] as const),
      ),
      Fiber.join,
    ),
  }
})

/**
 * The PATH's folders, then Homebrew's: a host the desktop app started may run without Homebrew on its PATH, and AXe lands
 * there once pier installs it.
 */
export function toolFolders(path: string | undefined): readonly string[] {
  return [...new Set([...(path ?? '').split(':').filter((folder) => folder !== ''), ...HOMEBREW_BINS])]
}

/** What a line of `brew install` says it is doing, such as `Downloading`; null for lines that are not a step. */
export function brewStep(line: string): string | null {
  const match = /^==> (.+)$/.exec(line.trim())
  if (match === null) return null
  const step = (match[1] ?? '')
    .replace(/\s*https?:\/\/\S+/g, '')
    .replace(/[.:\s]+$/, '')
    .trim()
  return step === '' ? null : step
}

/** Why `brew` failed, from its output: its last `Error:` line, else its last line. */
export function brewError(lines: readonly string[]): string {
  const text = lines.map((line) => line.trim()).filter((line) => line !== '')
  const error = text.findLast((line) => line.startsWith('Error: '))
  return error?.slice('Error: '.length) ?? text.at(-1) ?? 'Homebrew failed.'
}

const HOMEBREW_BINS = ['/opt/homebrew/bin', '/usr/local/bin']

const brewInstall = Effect.fnUntraced(function* (brew: string, step: (text: string) => Effect.Effect<void>) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(brew, ['install', AXE_FORMULA], { extendEnv: true }))
      const lines = yield* handle.all.pipe(
        Stream.decodeText(),
        Stream.splitLines,
        Stream.tap((line) => {
          const text = brewStep(line)
          return text === null ? Effect.void : step(text)
        }),
        Stream.runCollect,
      )
      if (Number(yield* handle.exitCode) !== 0) return yield* new PreviewError({ message: brewError(lines) })
    }),
  ).pipe(
    Effect.catchTag('PlatformError', (cause) =>
      Effect.fail(new PreviewError({ message: `Could not run Homebrew: ${cause.message}` })),
    ),
  )
})
