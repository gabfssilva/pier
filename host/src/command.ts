import type { PlatformError } from 'effect'
import { Effect, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

export type Output = { readonly stdout: string; readonly stderr: string; readonly code: number }

/** Runs `command` to completion and collects its output; a non-zero exit is not a failure here. */
export const run = Effect.fn('run')(function* (
  command: string,
  args: readonly string[],
  options: {
    readonly cwd?: string
    readonly env?: Readonly<Record<string, string>>
    /** Written to the command's standard input, which is then closed. */
    readonly stdin?: string | Uint8Array
  } = {},
): Effect.fn.Return<Output, PlatformError.PlatformError, ChildProcessSpawner.ChildProcessSpawner> {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* spawner.spawn(
        ChildProcess.make(command, args, {
          ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
          ...(options.env === undefined ? {} : { env: options.env }),
          extendEnv: true,
        }),
      )
      const input = options.stdin
      if (input !== undefined) {
        const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input
        yield* Stream.make(bytes).pipe(Stream.run(handle.stdin), Effect.forkScoped)
      }
      const [stdout, stderr, code] = yield* Effect.all(
        [
          handle.stdout.pipe(Stream.decodeText(), Stream.mkString),
          handle.stderr.pipe(Stream.decodeText(), Stream.mkString),
          handle.exitCode,
        ],
        { concurrency: 'unbounded' },
      )
      return { stdout, stderr, code: Number(code) }
    }),
  )
})

/** The last line of a command's output that isn't blank: where a command prints its answer or its reason for failing. */
export function lastLine(text: string): string {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .at(-1) ?? ''
  )
}
