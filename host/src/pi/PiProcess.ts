import { PiError } from '@pier/protocol'
import { type Cause, Deferred, Effect, Fiber, Option, Queue, Ref, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { PiCommand, PiRecord } from './wire.ts'
import { decodePiRecord, encodePiCommand } from './wire.ts'

const STDERR_LINES = 5

/** A command and the data pi answers it with. */
export type PiRequest = PiCommand extends infer C ? (C extends { readonly id: string } ? Omit<C, 'id'> : never) : never

/** One `pi --mode rpc` child process. It lives as long as the scope it was spawned in. */
export type PiProcess = {
  readonly request: (
    command: Exclude<PiRequest, { readonly type: 'extension_ui_response' }>,
  ) => Effect.Effect<unknown, PiError>
  /** Writes a record pi does not answer, such as an extension dialog response. */
  readonly notify: (command: Extract<PiCommand, { readonly type: 'extension_ui_response' }>) => Effect.Effect<void>
  /** Completes when the process has exited, with the last lines pi wrote to stderr. */
  readonly exited: Effect.Effect<PiExit>
}

export type PiExit = { readonly log: string }

/** The pi executable, the pier extension it loads, and pier's folder, which the extension reads `auto.json` from. */
export type PiLaunch = { readonly pi: string; readonly extension: string; readonly home: string }

/**
 * Spawns pi in RPC mode in `cwd` with the pier extension and calls `onRecord` with every record that is not a command
 * response, in order. Closing the scope ends pi's stdin, which asks pi to shut down.
 */
export const spawnPi = Effect.fn('spawnPi')(function* (
  launch: PiLaunch,
  cwd: string,
  args: readonly string[],
  onRecord: (record: PiRecord) => Effect.Effect<void>,
  env: Readonly<Record<string, string>> = {},
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const handle = yield* spawner
    .spawn(
      ChildProcess.make(launch.pi, ['--mode', 'rpc', '-e', launch.extension, ...args], {
        cwd,
        env: { PIER_HOME: launch.home, ...env },
        extendEnv: true,
      }),
    )
    .pipe(Effect.mapError((cause) => new PiError({ message: `Could not start pi: ${cause.message}` })))

  const outgoing = yield* Queue.unbounded<string, Cause.Done>()
  const pending = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<unknown, PiError>>>(new Map())
  const counter = yield* Ref.make(0)
  const exited = yield* Deferred.make<PiExit>()
  const encoder = new TextEncoder()

  yield* Effect.addFinalizer(() => Queue.end(outgoing))

  yield* Stream.fromQueue(outgoing).pipe(
    Stream.map((line) => encoder.encode(`${line}\n`)),
    Stream.run(handle.stdin),
    Effect.catchCause((cause) => Effect.logWarning('pi stdin closed', cause)),
    Effect.forkScoped,
  )

  // The last lines pi wrote to stderr explain an exit that left commands unanswered.
  const stderr = yield* Ref.make<readonly string[]>([])
  const stderrRead = yield* handle.stderr.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach((line) =>
      Ref.update(stderr, (lines) => [...lines, line].slice(-STDERR_LINES)).pipe(
        Effect.andThen(Effect.logDebug(`pi: ${line}`)),
      ),
    ),
    Effect.ignore,
    Effect.forkScoped,
  )

  const settle = Effect.fnUntraced(function* (id: string, result: Effect.Effect<unknown, PiError>) {
    const waiting = yield* Ref.modify(pending, (map) => [map.get(id), new Map([...map].filter(([key]) => key !== id))])
    if (waiting !== undefined) yield* Deferred.complete(waiting, result)
  })

  const read = Effect.fnUntraced(function* (line: string) {
    const decoded = decodePiRecord(line)
    if (Option.isNone(decoded)) return
    const record = decoded.value
    if (record.type !== 'response') return yield* onRecord(record)
    if (record.id === undefined)
      return yield* Effect.logWarning(`pi rejected a command: ${record.error ?? record.command}`)
    yield* settle(
      record.id,
      record.success
        ? Effect.succeed(record.data)
        : Effect.fail(new PiError({ message: record.error ?? `pi rejected ${record.command}` })),
    )
  })

  yield* handle.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(read),
    Effect.catchCause((cause) => Effect.logWarning('pi stdout failed', cause)),
    Effect.andThen(Fiber.await(stderrRead).pipe(Effect.timeoutOption('1 second'))),
    Effect.ensuring(
      Effect.gen(function* () {
        const waiting = yield* Ref.getAndSet(pending, new Map())
        const tail = (yield* Ref.get(stderr)).join('\n')
        const error = new PiError({ message: tail === '' ? 'pi exited' : `pi exited: ${tail}` })
        yield* Effect.forEach(waiting.values(), (deferred) => Deferred.fail(deferred, error))
        yield* Deferred.succeed(exited, { log: tail })
      }),
    ),
    Effect.forkScoped,
  )

  const write = (command: PiCommand) => Queue.offer(outgoing, encodePiCommand(command)).pipe(Effect.asVoid)

  const request = Effect.fn('PiProcess.request')(function* (
    command: Exclude<PiRequest, { readonly type: 'extension_ui_response' }>,
  ) {
    const id = `pier-${yield* Ref.updateAndGet(counter, (n) => n + 1)}`
    const deferred = yield* Deferred.make<unknown, PiError>()
    yield* Ref.update(pending, (map) => new Map([...map, [id, deferred]]))
    yield* write({ ...command, id })
    return yield* Deferred.await(deferred)
  })

  return {
    request,
    notify: write,
    exited: Deferred.await(exited),
  } satisfies PiProcess
})
