import { assert, it } from '@effect/vitest'
import type { Slots } from './slots.ts'
import { claim, force, free } from './slots.ts'

it('two children of a parent run at a time; the third waits and takes the first slot that frees', () => {
  let slots: Slots = new Map()
  const runs: boolean[] = []
  for (const child of ['bisect', 'profile', 'fix-draft']) {
    const [started, next] = claim(slots, 'p', child, 2)
    runs.push(started)
    slots = next
  }
  assert.deepStrictEqual(runs, [true, true, false])
  // Another parent has slots of its own.
  assert.isTrue(claim(slots, 'q', 'other', 2)[0])
  const [startedNext, afterBisect] = free(slots, 'p', 'bisect', 2)
  assert.strictEqual(startedNext, 'fix-draft')
  assert.deepStrictEqual(afterBisect.get('p'), { running: ['profile', 'fix-draft'], waiting: [] })
  const [none, afterProfile] = free(afterBisect, 'p', 'profile', 2)
  assert.strictEqual(none, null)
  assert.deepStrictEqual(free(afterProfile, 'p', 'fix-draft', 2)[1].has('p'), false)
})

it('a waiting child the user writes to runs past the limit, and one dropped while waiting leaves the queue', () => {
  let slots: Slots = new Map()
  for (const child of ['a', 'b', 'c', 'd']) slots = claim(slots, 'p', child, 2)[1]
  const forced = force(slots, 'p', 'd')
  assert.deepStrictEqual(forced.get('p'), { running: ['a', 'b', 'd'], waiting: ['c'] })
  const [started, dropped] = free(slots, 'p', 'c', 2)
  assert.strictEqual(started, null)
  assert.deepStrictEqual(dropped.get('p'), { running: ['a', 'b'], waiting: ['d'] })
})
