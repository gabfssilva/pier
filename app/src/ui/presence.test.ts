import { assert, it } from '@effect/vitest'
import { departed, nextLeaving, withLeaving } from './presence.ts'

const id = (item: string) => item

it('a removed item is remembered with the item it followed', () => {
  assert.deepStrictEqual(
    [...departed(['a', 'b', 'c', 'd'], ['a', 'd'], id)],
    [
      ['b', { item: 'b', after: 'a' }],
      ['c', { item: 'c', after: 'b' }],
    ],
  )
})

it('a removed first item is remembered as having nothing before it', () => {
  assert.deepStrictEqual([...departed(['a', 'b'], ['b'], id)], [['a', { item: 'a', after: null }]])
})

it('leaving items go back where they were, after the item they followed', () => {
  const leaving = departed(['a', 'b', 'c', 'd'], ['a', 'd'], id)
  assert.deepStrictEqual(
    withLeaving(['a', 'd'], leaving, id).map((entry) => `${entry.key}${entry.leaving ? '-' : ''}`),
    ['a', 'b-', 'c-', 'd'],
  )
})

it('a leaving item whose neighbour is gone for good ends the list', () => {
  const leaving = new Map([['b', { item: 'b', after: 'x' }]])
  assert.deepStrictEqual(
    withLeaving(['a'], leaving, id).map((entry) => entry.key),
    ['a', 'b'],
  )
})

it('nothing changes when no item left or came back', () => {
  const leaving = new Map([['b', { item: 'b', after: 'a' }]])
  assert.strictEqual(nextLeaving(leaving, new Map(), ['a'], id), leaving)
  assert.strictEqual(nextLeaving(leaving, new Map([['b', { item: 'b', after: 'a' }]]), ['a'], id), leaving)
})

it('an item that comes back stops leaving', () => {
  const leaving = new Map([['b', { item: 'b', after: 'a' }]])
  assert.deepStrictEqual([...nextLeaving(leaving, new Map(), ['a', 'b'], id).keys()], [])
})
