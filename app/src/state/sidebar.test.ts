import { assert, it } from '@effect/vitest'
import { ThreadId, type ThreadSummary } from '@pier/protocol'
import { Schema } from 'effect'
import { threadRows } from './sidebar.ts'

function thread(id: string, updatedAt: number, parentId: string | null = null): ThreadSummary {
  return {
    id: brand(id),
    title: id,
    cwd: '/p',
    updatedAt,
    status: 'done',
    parentId: parentId === null ? null : brand(parentId),
    worktree: false,
    pinned: false,
  }
}

it('top-level threads are newest first, and children follow their parent in the order the host lists them', () => {
  const rows = threadRows([
    thread('old', 1),
    thread('new', 3),
    thread('child-a', 2, 'old'),
    thread('child-b', 4, 'old'),
  ])
  assert.deepStrictEqual(
    rows.map((row) => `${row.depth}:${row.thread.id}`),
    ['0:new', '0:old', '1:child-a', '1:child-b'],
  )
})

it('a child whose parent is not listed shows at the top level', () => {
  const rows = threadRows([thread('orphan', 1, 'gone')])
  assert.deepStrictEqual(
    rows.map((row) => row.depth),
    [0],
  )
})

it('grandchildren stay at the child depth', () => {
  const rows = threadRows([thread('root', 1), thread('child', 2, 'root'), thread('grandchild', 3, 'child')])
  assert.deepStrictEqual(
    rows.map((row) => `${row.depth}:${row.thread.id}`),
    ['0:root', '1:child', '1:grandchild'],
  )
})

function brand(id: string): ThreadId {
  return Schema.decodeUnknownSync(ThreadId)(id)
}
