import { Buffer } from 'node:buffer'
import { PreviewError } from '@pier/protocol'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/** Runs `command` and returns its output as bytes; a missing program or a non-zero exit fails with `what` and stderr. */
export const runBytes = Effect.fn('runBytes')(function* (what: string, command: string, args: readonly string[]) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(ChildProcess.make(command, args, { extendEnv: true }))
      const [chunks, stderr, code] = yield* Effect.all(
        [Stream.runCollect(handle.stdout), handle.stderr.pipe(Stream.decodeText(), Stream.mkString), handle.exitCode],
        { concurrency: 'unbounded' },
      )
      if (Number(code) !== 0) {
        return yield* new PreviewError({ message: `${what}: ${stderr.trim() || `${command} exited with ${code}`}` })
      }
      return new Uint8Array(Buffer.concat(chunks))
    }),
  ).pipe(
    Effect.catchTag('PlatformError', (cause) =>
      Effect.fail(new PreviewError({ message: `${what}: ${cause.message}` })),
    ),
  )
})

/** Runs `command` and returns its standard output as text, failing like `runBytes`. */
export const runText = (what: string, command: string, args: readonly string[]) =>
  Effect.map(runBytes(what, command, args), (bytes) => new TextDecoder().decode(bytes))
