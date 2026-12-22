import { Clock, Effect, Schedule, SynchronizedRef } from 'effect'

type Use = {
  readonly bootedByPier: boolean
  /** Frame streams open on the device. */
  readonly watchers: number
  readonly lastUsed: number
}

const FRESH: Use = { bootedByPier: false, watchers: 0, lastUsed: 0 }

export type Usage = Effect.Success<ReturnType<typeof makeUsage>>

/**
 * Tracks the devices pier booted and when anything last used them. `shutdown` runs for one that nothing used or watched
 * for `idleMs`, and for every one still running when the scope closes.
 */
export const makeUsage = Effect.fn('makeUsage')(function* (
  idleMs: number,
  shutdown: (id: string) => Effect.Effect<void>,
) {
  const uses = yield* SynchronizedRef.make<ReadonlyMap<string, Use>>(new Map())
  const change = (id: string, f: (use: Use) => Use) =>
    SynchronizedRef.update(uses, (map) => new Map([...map, [id, f(map.get(id) ?? FRESH)]]))
  const stamped = (id: string, f: (use: Use, now: number) => Use) =>
    Effect.flatMap(Clock.currentTimeMillis, (now) => change(id, (use) => f(use, now)))
  const bootedOnes = (keep: (use: Use) => boolean) =>
    Effect.map(SynchronizedRef.get(uses), (map) =>
      [...map].filter(([, use]) => use.bootedByPier && keep(use)).map(([id]) => id),
    )
  const stop = (id: string) => change(id, (use) => ({ ...use, bootedByPier: false })).pipe(Effect.andThen(shutdown(id)))

  yield* Clock.currentTimeMillis.pipe(
    Effect.flatMap((now) => bootedOnes((use) => use.watchers === 0 && now - use.lastUsed >= idleMs)),
    Effect.flatMap((idle) => Effect.forEach(idle, stop, { discard: true })),
    Effect.repeat(Schedule.spaced('30 seconds')),
    Effect.forkScoped,
  )
  yield* Effect.addFinalizer(() =>
    Effect.flatMap(
      bootedOnes(() => true),
      (ids) => Effect.forEach(ids, stop),
    ),
  )

  return {
    touch: (id: string) => stamped(id, (use, now) => ({ ...use, lastUsed: now })),
    booted: (id: string) => stamped(id, (use, now) => ({ ...use, bootedByPier: true, lastUsed: now })),
    /** Something else shut the device down. */
    stopped: (id: string) => change(id, (use) => ({ ...use, bootedByPier: false })),
    /** Holds the device in use for as long as the scope stays open. */
    watch: (id: string) =>
      Effect.acquireRelease(
        change(id, (use) => ({ ...use, watchers: use.watchers + 1 })),
        () => stamped(id, (use, now) => ({ ...use, watchers: use.watchers - 1, lastUsed: now })),
      ),
  }
})
