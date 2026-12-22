import type { ThreadStatus } from '@pier/protocol'
import { ThreadId } from '@pier/protocol'
import { assert, it } from 'vitest'
import type { Layout } from './Git.ts'
import { branchFromHead, layoutOf } from './Git.ts'
import type { SessionInfo } from './Sessions.ts'
import type { StateData } from './State.ts'
import { EMPTY_STATE } from './State.ts'
import type { ThreadRecord } from './sidebar.ts'
import { buildShelf, buildSidebar, childrenOf, colorOf, mergeThreads, projectOf } from './sidebar.ts'

function record(
  id: string,
  cwd: string,
  updatedAt: number,
  parentId: string | null = null,
  status: ThreadStatus = 'done',
): ThreadRecord {
  return {
    id: ThreadId.make(id),
    title: id,
    cwd,
    updatedAt,
    createdAt: updatedAt,
    status,
    parentId: parentId === null ? null : ThreadId.make(parentId),
    spawned: false,
  }
}

const main: Layout = { root: '/w/api', main: '/w/api', worktree: false, branch: 'main' }
const worktree: Layout = { root: '/p/wt/api/fix', main: '/w/api', worktree: true, branch: 'wt/fix' }
const layouts = new Map<string, Layout | null>([
  ['/w/api', main],
  ['/w/web', null],
  ['/p/wt/api/fix', worktree],
])
const state: StateData = { ...EMPTY_STATE, projects: ['/w/api', '/w/web'] }

function sidebar(threads: readonly ThreadRecord[], pier: StateData = state, now = 0) {
  return buildSidebar({ threads, state: pier, layouts, account: 'Ana', now })
}

it('projects keep the order and colours they were added in, and folders that are gone are left out', () => {
  const result = sidebar([record('a', '/w/api', 10), record('b', '/w/web', 30)], {
    ...state,
    projects: ['/w/api', '/gone', '/w/web'],
  })
  assert.deepStrictEqual(
    result.projects.map((project) => [project.name, project.color, project.branch]),
    [
      ['api', 'coral', 'main'],
      ['web', 'amber', null],
    ],
  )
  assert.strictEqual(result.account.name, 'Ana')
})

it('a worktree thread is listed under its main repository and marked as a worktree', () => {
  const result = sidebar([record('a', '/w/api', 10), record('w', '/p/wt/api/fix', 20)])
  assert.deepStrictEqual(
    result.projects[0]?.threads.map((thread) => [thread.id, thread.worktree]),
    [
      ['w', true],
      ['a', false],
    ],
  )
  assert.strictEqual(projectOf('/p/wt/api/fix/pkg', { ...worktree }), '/w/api/pkg')
})

it('threads are newest first with child threads right after their parent', () => {
  const result = sidebar([
    record('old', '/w/api', 10),
    record('parent', '/w/api', 20),
    record('child', '/w/api', 5, 'parent'),
    record('new', '/w/api', 30),
  ])
  assert.deepStrictEqual(
    result.projects[0]?.threads.map((thread) => thread.id),
    ['new', 'parent', 'child', 'old'],
  )
})

it('settled threads and threads snoozed until later leave the lists and are counted; pinned ones are listed too', () => {
  const pier: StateData = {
    ...state,
    pinned: ['p'],
    snoozed: { s: 100, back: 50 },
    settled: { d: 40 },
  }
  const result = sidebar(
    [record('p', '/w/web', 1), record('s', '/w/api', 2), record('back', '/w/api', 3), record('d', '/w/api', 4)],
    pier,
    60,
  )
  assert.deepStrictEqual(
    result.projects.map((project) => project.threads.map((thread) => [thread.id, thread.pinned])),
    [[['back', false]], [['p', true]]],
  )
  assert.deepStrictEqual(
    result.pinned.map((pinned) => [pinned.thread.id, pinned.color]),
    [['p', 'blue']],
  )
  assert.deepStrictEqual([result.snoozed, result.settled], [1, 1])
})

it('the Snoozed page lists what comes back soonest first, the Settled page what was settled last first', () => {
  const pier: StateData = { ...state, snoozed: { a: 300, b: 200, gone: 10 }, settled: { c: 1, d: 2 } }
  const threads = ['a', 'b', 'gone', 'c', 'd'].map((id) => record(id, '/w/api', 0))
  const shelf = (kind: 'snoozed' | 'settled') =>
    buildShelf(kind, { threads, state: pier, layouts, now: 100 }).map((item) => [
      item.thread.id,
      item.at,
      item.projectName,
    ])
  assert.deepStrictEqual(shelf('snoozed'), [
    ['b', 200, 'api'],
    ['a', 300, 'api'],
  ])
  assert.deepStrictEqual(shelf('settled'), [
    ['d', 2, 'api'],
    ['c', 1, 'api'],
  ])
})

it('a running thread shows its live status, a fork points at its parent, and an unwritten thread still appears', () => {
  const info = (id: string, parentPath: string | null): SessionInfo => ({
    id: ThreadId.make(id),
    path: `/sessions/${id}.jsonl`,
    cwd: '/w/api',
    title: id,
    status: 'done',
    updatedAt: 10,
    createdAt: 10,
    parentPath,
    promptIds: [],
    agent: null,
  })
  const index = new Map([info('p', null), info('k', '/sessions/p.jsonl')].map((session) => [session.id, session]))
  const live = new Map([
    [
      ThreadId.make('k'),
      { status: 'working' as const, title: 'Profiling', cwd: '/w/api', updatedAt: 50, parentId: null },
    ],
    [ThreadId.make('n'), { status: 'working' as const, title: 'New', cwd: '/w/web', updatedAt: 5, parentId: null }],
  ])
  assert.deepStrictEqual(
    mergeThreads(index, live).map((thread) => [thread.id, thread.status, thread.title, thread.parentId]),
    [
      ['p', 'done', 'p', null],
      ['k', 'working', 'Profiling', 'p'],
      ['n', 'working', 'New', null],
    ],
  )
})

it('a folder not added yet gets the next colour', () => {
  assert.strictEqual(colorOf(['/a', '/b'], '/c'), 'amber')
  assert.strictEqual(colorOf(['/a', '/b', '/c', '/d', '/e'], '/e'), 'violet')
  assert.strictEqual(colorOf(['/a', '/b', '/c', '/d', '/e'], '/f'), 'coral')
})

it('the layout tells a linked worktree from its main work tree, and reads the branch from HEAD', () => {
  assert.deepStrictEqual(layoutOf('/p/wt/fix', '/w/api/.git/worktrees/fix', 'ref: refs/heads/wt/fix\n'), {
    root: '/p/wt/fix',
    main: '/w/api',
    worktree: true,
    branch: 'wt/fix',
  })
  assert.deepStrictEqual(layoutOf('/w/api', '/w/api/.git', null), {
    root: '/w/api',
    main: '/w/api',
    worktree: false,
    branch: null,
  })
  assert.strictEqual(branchFromHead('a41c9e2f00b1c2d3e4f5a6b7c8d9e0f1a2b3c4d5\n'), 'a41c9e2')
  assert.strictEqual(branchFromHead('garbage'), null)
})

it('child threads follow their parent in the order they started, and a child pi has not written sits under it', () => {
  const link = (parent: string) => ({ parent, call: 'c1', name: parent, instructions: '', tools: null })
  const info = (id: string, createdAt: number, parentPath: string | null, child: boolean): SessionInfo => ({
    id: ThreadId.make(id),
    path: `/sessions/${id}.jsonl`,
    cwd: '/w/api',
    title: id,
    status: 'done',
    updatedAt: 100 - createdAt,
    createdAt,
    parentPath,
    promptIds: [],
    agent: child ? link('p') : null,
  })
  const index = new Map(
    [
      info('p', 1, null, false),
      info('bisect', 2, '/sessions/p.jsonl', true),
      info('profile', 3, '/sessions/p.jsonl', true),
      info('fork', 4, '/sessions/p.jsonl', false),
      // A fork of a child copies the child's link; its parent is the child.
      info('again', 5, '/sessions/bisect.jsonl', true),
    ].map((session) => [session.id, session]),
  )
  const live = new Map([
    [
      ThreadId.make('fix-draft'),
      { status: 'queued' as const, title: 'fix-draft', cwd: '/w/api', updatedAt: 200, parentId: ThreadId.make('p') },
    ],
  ])
  const records = mergeThreads(index, live)
  assert.deepStrictEqual(
    sidebar(records).projects[0]?.threads.map((thread) => [thread.id, thread.parentId]),
    [
      ['p', null],
      ['bisect', 'p'],
      ['again', 'bisect'],
      ['profile', 'p'],
      ['fork', 'p'],
      ['fix-draft', 'p'],
    ],
  )
  const ids = (parent: string, deep: boolean) =>
    childrenOf(records, ThreadId.make(parent), deep).map((id): string => id)
  assert.deepStrictEqual(ids('p', false), ['bisect', 'profile', 'fix-draft'])
  assert.deepStrictEqual(ids('bisect', true), [])
})
