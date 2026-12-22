import { assert, it } from '@effect/vitest'
import { Effect, Exit, Ref, Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { makeUsage } from './usage.ts'

const IDLE = 10 * 60 * 1000

/** A usage tracker whose shutdowns land in `stopped`, in a scope the test closes. */
const tracked = Effect.gen(function* () {
  const stopped = yield* Ref.make<readonly string[]>([])
  const scope = yield* Scope.make()
  const usage = yield* makeUsage(IDLE, (id) => Ref.update(stopped, (ids) => [...ids, id])).pipe(Scope.provide(scope))
  return { usage, scope, stopped: Ref.get(stopped) }
})

it.effect('a device pier booted shuts down once after the idle time, and use pushes that back', () =>
  Effect.gen(function* () {
    const { usage, scope, stopped } = yield* tracked
    yield* usage.booted('sim')
    yield* TestClock.adjust('9 minutes')
    yield* usage.touch('sim')
    yield* TestClock.adjust('9 minutes')
    assert.deepStrictEqual(yield* stopped, [])
    yield* TestClock.adjust('90 seconds')
    assert.deepStrictEqual(yield* stopped, ['sim'])
    yield* Scope.close(scope, Exit.void)
    assert.deepStrictEqual(yield* stopped, ['sim'])
  }),
)

it.effect('a device someone watches stays on, and the idle time counts from when the last watcher left', () =>
  Effect.gen(function* () {
    const { usage, stopped } = yield* tracked
    yield* usage.booted('sim')
    const watching = yield* Scope.make()
    yield* usage.watch('sim').pipe(Scope.provide(watching))
    yield* TestClock.adjust('30 minutes')
    assert.deepStrictEqual(yield* stopped, [])
    yield* Scope.close(watching, Exit.void)
    yield* TestClock.adjust('9 minutes')
    assert.deepStrictEqual(yield* stopped, [])
    yield* TestClock.adjust('90 seconds')
    assert.deepStrictEqual(yield* stopped, ['sim'])
  }),
)

it.effect('a device pier did not boot is never shut down; the ones it booted are when the host stops', () =>
  Effect.gen(function* () {
    const { usage, scope, stopped } = yield* tracked
    yield* usage.touch('phone')
    yield* usage.booted('sim')
    yield* usage.booted('emulator')
    yield* usage.stopped('emulator')
    yield* TestClock.adjust('1 minute')
    yield* Scope.close(scope, Exit.void)
    assert.deepStrictEqual(yield* stopped, ['sim'])
  }),
)
