import type { Ask, InboxEntry, Turn } from '@pier/protocol'
import { ThreadId } from '@pier/protocol'
import { assert, it } from 'vitest'
import type { Layout } from '../Git.ts'
import { EMPTY_STATE } from '../State.ts'
import type { ThreadRecord } from '../sidebar.ts'
import type { ItemContext, Stored } from './items.ts'
import { askId, buildItems, joinChoices, prune, runEntry, wokeEntry } from './items.ts'

const threadId = ThreadId.make('t1')

function turn(overrides: Partial<Turn>): Turn {
  return {
    id: 'turn',
    entryId: null,
    prompt: 'Fix the flaky e2e',
    attachments: [],
    steered: false,
    steps: [],
    answer: '',
    status: 'done',
    error: null,
    model: null,
    provider: null,
    startedAt: 1_000,
    durationMs: 500,
    ...overrides,
  }
}

const record: ThreadRecord = {
  id: threadId,
  title: 'Fix flaky e2e',
  cwd: '/w/api',
  updatedAt: 0,
  createdAt: 0,
  status: 'done',
  parentId: null,
  spawned: false,
}
const layout: Layout = { root: '/w/api', main: '/w/api', worktree: false, branch: 'main' }
const context: ItemContext = {
  threads: new Map([[threadId, record]]),
  layouts: new Map([['/w/api', layout]]),
  state: { ...EMPTY_STATE, projects: ['/w/web', '/w/api'] },
  read: new Set(),
  now: 10_000,
}

function stored(entry: Partial<InboxEntry>, source = 'workflows'): Stored {
  return {
    source,
    woke: false,
    entry: {
      key: 'k',
      status: 'failed',
      title: 'Refresh benchmark tables failed',
      detail: null,
      project: null,
      threadId: null,
      action: 'retry',
      at: 0,
      ...entry,
    },
  }
}

it('a finished run that changed files offers Review changes and counts the files', () => {
  const entry = runEntry(threadId, 'Fix flaky e2e', turn({ steps: [{ _tag: 'Checkpoint', id: 'c', files: 3 }] }))
  assert.deepStrictEqual(entry, {
    key: 'run:t1',
    status: 'done',
    title: 'Fix flaky e2e finished',
    detail: '3 files changed',
    project: null,
    threadId,
    action: 'review-changes',
    at: 1_500,
  })
})

it('a finished run that changed nothing shows the first line of its answer', () => {
  const entry = runEntry(threadId, 'Why CI got slower', turn({ answer: '\nThe cache step.\nMore detail.' }))
  assert.strictEqual(entry?.detail, 'The cache step.')
  assert.strictEqual(entry?.action, null)
})

it('a failed run offers Retry with pi’s error, and a stopped run leaves nothing', () => {
  const failed = runEntry(threadId, 'Refresh', turn({ status: 'failed', error: 'oMLX not responding' }))
  assert.strictEqual(failed?.status, 'failed')
  assert.strictEqual(failed?.title, 'Refresh failed')
  assert.strictEqual(failed?.detail, 'oMLX not responding')
  assert.strictEqual(failed?.action, 'retry')
  const long = runEntry(threadId, 'Refresh', turn({ status: 'failed', error: `404: ${'x'.repeat(300)}\nmore` }))
  assert.strictEqual(long?.detail?.length, 120)
  const exited = runEntry(threadId, 'Refresh', turn({ status: 'exited', error: 'pi exited' }))
  assert.strictEqual(exited?.status, 'failed')
  assert.strictEqual(exited?.action, 'retry')
  assert.strictEqual(runEntry(threadId, 'Refresh', turn({ status: 'aborted' })), null)
  // A child thread's failure reaches the user through its parent's run, which pi may not have indexed yet.
  assert.strictEqual(runEntry(threadId, 'bisect', turn({ status: 'failed', error: 'oMLX not responding' }), true), null)
})

it('items of a thread take its project, colour and branch; an explicit project wins', () => {
  const [ofThread, ofProject] = buildItems(
    [stored({ key: 'a', threadId, at: 2 }), stored({ key: 'b', project: '/w/web', at: 1 })],
    [],
    context,
  )
  assert.deepStrictEqual(ofThread?.project, { path: '/w/api', name: 'api', color: 'blue' })
  assert.deepStrictEqual(ofThread?.thread, { id: threadId, title: 'Fix flaky e2e', branch: 'main' })
  assert.deepStrictEqual(ofProject?.project, { path: '/w/web', name: 'web', color: 'coral' })
  assert.strictEqual(ofProject?.thread, null)
})

it('asks become Needs you items; a question lists its choices, newest first with the read ones marked', () => {
  const question: Ask = {
    _tag: 'Dialog',
    id: 'q',
    kind: 'select',
    title: 'Which pagination strategy?',
    message: null,
    options: ['Cursor by last key', 'offset + limit', 'keep it as is'],
    placeholder: null,
    prefill: null,
  }
  const approval: Ask = {
    _tag: 'Permission',
    id: 'p',
    title: 'Run 2 commands',
    subjects: ['gh release', 'git push'],
    batch: true,
  }
  const items = buildItems(
    [stored({ key: 'old', at: 1 })],
    [
      { threadId, ask: question, at: 5, woke: false },
      { threadId, ask: approval, at: 9, woke: true },
    ],
    { ...context, read: new Set([askId(threadId, 'q')]) },
  )
  assert.deepStrictEqual(
    items.map((item) => [item.title, item.status, item.detail, item.woke, item.read]),
    [
      ['Run 2 commands', 'needs-you', null, true, false],
      ['Which pagination strategy?', 'needs-you', 'Cursor by last key, offset + limit, or keep it as is', false, true],
      ['Refresh benchmark tables failed', 'failed', null, false, false],
    ],
  )
})

it('items of a thread snoozed until later wait for the snooze to end', () => {
  const snoozed = { ...context, state: { ...context.state, snoozed: { t1: 20_000 } } }
  const items = buildItems([stored({ threadId, key: 'run' }), stored({ key: 'other' })], [], snoozed)
  assert.deepStrictEqual(
    items.map((item) => item.id),
    ['workflows:other'],
  )
  assert.strictEqual(buildItems([stored({ threadId })], [], { ...snoozed, now: 20_000 }).length, 1)
})

it('a woke reminder needs the user and names the thread', () => {
  const entry = wokeEntry(threadId, 'Release 0.9 checklist', 7)
  assert.strictEqual(entry.status, 'needs-you')
  assert.strictEqual(entry.title, 'Release 0.9 checklist')
  assert.strictEqual(entry.threadId, threadId)
})

it('pruning keeps unread items, drops old read ones, and caps the count newest first', () => {
  const items = [stored({ key: 'a', at: 0 }), stored({ key: 'b', at: 50 }), stored({ key: 'c', at: 90 })]
  const read = new Set(['workflows:a', 'workflows:b'])
  assert.deepStrictEqual(
    prune(items, read, 100, 60, 10).map(({ entry }) => entry.key),
    ['c', 'b'],
  )
  assert.deepStrictEqual(
    prune(items, new Set(), 100, 60, 2).map(({ entry }) => entry.key),
    ['c', 'b'],
  )
})

it('choices read as a list', () => {
  assert.strictEqual(joinChoices(['a']), 'a')
  assert.strictEqual(joinChoices(['a', 'b']), 'a or b')
  assert.strictEqual(joinChoices(['a', 'b', 'c']), 'a, b, or c')
})
