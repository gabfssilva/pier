import type { PlatformError } from 'effect'
import { Effect, Option, Queue, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { HostMessage, RunnerMessage } from './wire.ts'
import { decodeRunnerLine, encodeHostMessage } from './wire.ts'

/** A workflow runner process; it lives as long as the scope it was spawned in. */
export type RunnerProcess = {
  /** What the runner reports, until it exits. */
  readonly messages: Stream.Stream<RunnerMessage, PlatformError.PlatformError>
  readonly send: (message: HostMessage) => Effect.Effect<void>
  /** The last lines the workflow wrote to stderr, which explain an exit without a result. */
  readonly stderr: Effect.Effect<string>
}

const STDERR_LINES = 8

// The pi package ships the runner bundled and its launcher points `PIER_RUNNER` at it; from the repo it is the source.
const RUNNER = process.env.PIER_RUNNER ?? new URL('./runner.ts', import.meta.url).pathname

/**
 * Starts the runner on `file` with the runtime the host runs on: bun and Node (from 22.18) both run TypeScript, so the
 * workflows need no build step on either.
 */
export const spawnRunner = Effect.fn('spawnRunner')(function* (mode: 'describe' | 'run', file: string, cwd: string) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner.spawn(
    ChildProcess.make(process.execPath, [RUNNER, mode, file], { cwd, extendEnv: true, forceKillAfter: '3 seconds' }),
  )
  const outgoing = yield* Queue.unbounded<string>()
  const encoder = new TextEncoder()
  yield* Stream.fromQueue(outgoing).pipe(
    Stream.map((line) => encoder.encode(`${line}\n`)),
    Stream.run(handle.stdin),
    Effect.ignore,
    Effect.forkScoped,
  )
  const tail = yield* Ref.make<readonly string[]>([])
  yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) => Ref.update(tail, (lines) => [...lines, line].slice(-STDERR_LINES))),
    Effect.ignore,
    Effect.forkScoped,
  )
  return {
    messages: handle.stdout.pipe(Stream.decodeText(), Stream.splitLines, Stream.filterMap(decodeRunnerLine)),
    send: (message) => Queue.offer(outgoing, encodeHostMessage(message)).pipe(Effect.asVoid),
    stderr: Ref.get(tail).pipe(Effect.map((lines) => lines.join('\n').trim())),
  } satisfies RunnerProcess
})

/** A file's exports, or why it cannot run, from a runner in describe mode. */
export const describeWorkflow = Effect.fn('describeWorkflow')(function* (file: string, cwd: string) {
  const outcome = yield* Effect.scoped(
    Effect.gen(function* () {
      const runner = yield* spawnRunner('describe', file, cwd)
      const messages = yield* Stream.runCollect(runner.messages)
      const failed = messages.find((message) => message._tag === 'Failed')
      const described = messages.find((message) => message._tag === 'Describe')
      if (failed !== undefined) return { exports: described?.exports ?? {}, error: failed.error }
      if (described !== undefined) return { exports: described.exports, error: null }
      const stderr = yield* runner.stderr
      return { exports: {}, error: stderr === '' ? 'The workflow could not be loaded' : stderr }
    }),
  ).pipe(Effect.timeoutOption('20 seconds'))
  return Option.getOrElse(outcome, () => ({ exports: {}, error: 'Loading the workflow took longer than 20 seconds' }))
})
