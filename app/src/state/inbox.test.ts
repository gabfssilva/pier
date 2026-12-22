import { assert, it } from '@effect/vitest'
import { type InboxItem, ThreadId } from '@pier/protocol'
import { Schema } from 'effect'
import {
  type Answered,
  codeSpans,
  freshItems,
  knownAfter,
  noticeKey,
  noticeOf,
  placeOf,
  tabCount,
  threadOfPath,
  withAnswered,
} from './inbox.ts'

const brand = Schema.decodeUnknownSync(ThreadId)

function item(id: string, at: number, overrides: Partial<InboxItem> = {}): InboxItem {
  return {
    id,
    status: 'done',
    title: id,
    detail: null,
    woke: false,
    project: { path: '/p', name: 'pier', color: 'teal' },
    thread: { id: brand(`t-${id}`), title: `Thread ${id}`, branch: 'main' },
    action: null,
    ask: null,
    at,
    read: false,
    ...overrides,
  }
}

const approval = item('a', 3, {
  status: 'needs-you',
  title: 'Run 2 commands',
  ask: {
    _tag: 'Permission',
    id: 'ask-1',
    title: 'Run 2 commands',
    subjects: ['gh release create', 'git push'],
    batch: true,
  },
})

it('counts a tab by status, and All by every item', () => {
  const items = [approval, item('b', 2, { status: 'failed' }), item('c', 1)]
  assert.strictEqual(tabCount(items, 'all'), 3)
  assert.strictEqual(tabCount(items, 'needs-you'), 1)
  assert.strictEqual(tabCount(items, 'failed'), 1)
  assert.strictEqual(tabCount(items, 'done'), 1)
})

it('an ask names its thread; a run names its project', () => {
  assert.deepStrictEqual(placeOf(approval), { name: 'Thread a', color: 'teal' })
  assert.deepStrictEqual(placeOf(item('b', 2, { status: 'failed' })), { name: 'pier', color: 'teal' })
  assert.strictEqual(placeOf(item('c', 1, { project: null, thread: null })), null)
})

it('backticks mark code, and an unpaired one stays as text', () => {
  assert.deepStrictEqual(codeSpans('oMLX not responding at `127.0.0.1:8123`'), [
    { text: 'oMLX not responding at ', code: false },
    { text: '127.0.0.1:8123', code: true },
  ])
  assert.deepStrictEqual(codeSpans('a `b'), [{ text: 'a `b', code: false }])
})

it('an answered ask keeps its row until it folds, even after the host drops it', () => {
  const answered: ReadonlyMap<string, Answered> = new Map([['a', { item: approval, outcome: 'once', at: 10 }]])
  const others = [item('b', 4), item('c', 1)]
  assert.deepStrictEqual(
    withAnswered(others, answered, new Set()).map(({ id }) => id),
    ['b', 'a', 'c'],
  )
  assert.deepStrictEqual(
    withAnswered([approval, ...others], answered, new Set(['a'])).map(({ id }) => id),
    ['b', 'c'],
  )
})

it('an approval notifies with Allow once and its first call', () => {
  assert.deepStrictEqual(noticeOf(approval), {
    id: 'a',
    title: 'Approval needed',
    body: 'gh release create',
    actions: [
      { id: 'allow-once', label: 'Allow once' },
      { id: 'open', label: 'Open' },
    ],
  })
  assert.deepStrictEqual(
    noticeOf(item('b', 2, { status: 'failed', title: 'Refresh failed', detail: 'at `x`', action: 'retry' })),
    {
      id: 'b',
      title: 'Refresh failed',
      body: 'at x',
      actions: [
        { id: 'retry', label: 'Retry' },
        { id: 'open', label: 'Open' },
      ],
    },
  )
})

it('notifies unread news once, and again when an item comes back with a new time', () => {
  const first = item('b', 2)
  const known = new Set([noticeKey(first)])
  assert.deepStrictEqual(freshItems([first], known, null), [])
  assert.deepStrictEqual(
    freshItems([item('b', 5)], known, null).map(({ at }) => at),
    [5],
  )
  assert.deepStrictEqual(freshItems([item('b', 5, { read: true })], known, null), [])
  assert.deepStrictEqual(freshItems([item('b', 5)], known, brand('t-b')), [])
})

it('counts every item there at first as told, and later only the unread ones', () => {
  const first = knownAfter(null, [item('a', 1, { read: true })])
  assert.isFalse(freshItems([item('a', 1)], first, null).length > 0)
  const later = knownAfter(first, [item('b', 2, { read: true })])
  assert.deepStrictEqual(
    freshItems([item('b', 2)], later, null).map(({ at }) => at),
    [2],
  )
  assert.deepStrictEqual(freshItems([item('b', 2)], knownAfter(later, [item('b', 2)]), null), [])
})

it('reads the thread in view from its route', () => {
  assert.strictEqual(threadOfPath('/thread/abc%20d'), 'abc d')
  assert.strictEqual(threadOfPath('/inbox'), null)
  assert.strictEqual(threadOfPath('/thread/abc/more'), null)
})
