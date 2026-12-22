import { spawn } from 'node:child_process'
import type { ThreadId } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Path, Ref, Stream } from 'effect'
import { HostPaths } from './HostPaths.ts'
import { Threads } from './Threads.ts'

/**
 * How the host ends. It outlives its windows, so running threads and triggers go on, and it stops only when asked: now,
 * or once no thread is working, which is how an update restarts it without cutting a run short.
 */
export class Lifetime extends Context.Service<
  Lifetime,
  {
    /** Ends the host now, or after the last working thread finishes when `when` is `idle`. */
    stop(when: 'now' | 'idle'): Effect.Effect<void>
    /** Stops like `stop`, and the pi package's launcher starts the installed host once this one has exited. */
    restart(when: 'now' | 'idle'): Effect.Effect<void>
    /** The threads working right now, which hold an `idle` stop back. */
    readonly working: Effect.Effect<readonly { readonly id: ThreadId; readonly title: string }[]>
  }
>()('pier/Lifetime') {
  static readonly layer = Layer.effect(
    Lifetime,
    Effect.gen(function* () {
      const threads = yield* Threads
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const scope = yield* Effect.scope
      const stopping = yield* Ref.make<'now' | 'idle' | null>(null)

      const working = threads.live.pipe(
        Stream.take(1),
        Stream.runHead,
        Effect.map((first) =>
          first._tag === 'None'
            ? []
            : [...first.value]
                .filter(([, summary]) => summary.status === 'working')
                .map(([id, { title }]) => ({ id, title })),
        ),
      )

      const idle = threads.live.pipe(
        Stream.filter((live) => ![...live.values()].some((summary) => summary.status === 'working')),
        Stream.take(1),
        Stream.runDrain,
      )

      // The runtime turns SIGTERM into an orderly shutdown: the server closes and every pi process is ended. That waits
      // for each pi to exit, and a pi blocked in a system call (a macOS folder-access prompt nobody answers) never
      // does, so the host leaves without it after a while.
      const exit = Effect.sleep('150 millis').pipe(
        Effect.andThen(
          Effect.sync(() => {
            setTimeout(() => {
              console.error('pier host: a child process did not stop within 10 seconds; exiting without it')
              process.exit(1)
            }, 10_000).unref()
            process.kill(process.pid, 'SIGTERM')
          }),
        ),
      )

      // The launcher waits for this process to exit, so the new host can take the port.
      const successor = Effect.gen(function* () {
        const launch = path.join(paths.packageDir, 'dist', 'launch.mjs')
        if (!(yield* fs.exists(launch).pipe(Effect.orElseSucceed(() => false)))) return
        yield* Effect.sync(() =>
          spawn(process.execPath, [launch, '--after', String(process.pid)], {
            detached: true,
            stdio: 'ignore',
          }).unref(),
        )
      })

      const end = Effect.fn('Lifetime.end')(function* (when: 'now' | 'idle', then: Effect.Effect<void>) {
        const before = yield* Ref.getAndSet(stopping, when === 'now' ? 'now' : 'idle')
        if (before === 'now' || (before === 'idle' && when === 'idle')) return
        yield* Effect.log(when === 'now' ? 'pier host stopping' : 'pier host stopping once no thread is working')
        yield* (when === 'idle' ? idle : Effect.void).pipe(
          Effect.andThen(then),
          Effect.andThen(exit),
          Effect.forkIn(scope),
        )
      })

      return Lifetime.of({
        stop: (when) => end(when, Effect.void),
        restart: (when) => end(when, successor),
        working,
      })
    }),
  )
}
