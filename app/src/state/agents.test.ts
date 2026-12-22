import type { ChildThread, Step, Turn } from '@pier/protocol'
import { ThreadId } from '@pier/protocol'
import { assert, it } from 'vitest'
import { aroundChildren, childrenByTurn, costNote, elapsed, returnedLine } from './agents.ts'

function child(name: string, overrides: Partial<ChildThread> = {}): ChildThread {
  return {
    threadId: ThreadId.make(name),
    call: null,
    name,
    status: 'working',
    line: '',
    model: 'Laguna S 2.1',
    startedAt: 1_000,
    endedAt: null,
    answer: '',
    patch: 'none',
    ...overrides,
  }
}

function tool(id: string, name: string, script = false): Step {
  return {
    _tag: 'Tool',
    id,
    name,
    summary: '',
    status: 'done',
    startedAt: null,
    durationMs: null,
    output: '',
    edit: null,
    script: script ? { code: '', writing: false, calls: [], returnedBytes: null } : null,
    view: null,
  }
}

function turn(id: string, startedAt: number, steps: readonly Step[]): Turn {
  return {
    id,
    entryId: null,
    prompt: 'p',
    attachments: [],
    steered: false,
    steps,
    answer: '',
    status: 'done',
    error: null,
    model: null,
    provider: null,
    startedAt,
    durationMs: 1,
  }
}

const thought: Step = { _tag: 'Thought', id: 'th', text: 'Plan', durationMs: 4000, streaming: false }

it('a child sits in the turn that holds its call, or the latest turn that began before it', () => {
  const turns = [turn('t1', 0, [tool('a1', 'agent')]), turn('t2', 5_000, [tool('read-1', 'read')])]
  const placed = childrenByTurn(turns, [
    child('bisect', { call: 'a1' }),
    child('mcp', { startedAt: 6_000 }),
    child('fix-draft', { status: 'queued', startedAt: null }),
  ])
  assert.deepStrictEqual(
    [...placed].map(([id, rows]) => [id, rows.map((row) => row.name)]),
    [
      ['t1', ['bisect']],
      ['t2', ['mcp', 'fix-draft']],
    ],
  )
})

it('the card follows the first agent call; its calls and waits leave the trail, a codemode script stays', () => {
  const steps = [
    thought,
    tool('a1', 'pier_agent_spawn'),
    tool('a2', 'pier_agent_spawn'),
    tool('r1', 'read'),
    tool('w1', 'pier_agent_wait'),
  ]
  const rows = [child('bisect', { call: 'a1' }), child('profile', { call: 'a2' })]
  const direct = aroundChildren(steps, rows)
  assert.deepStrictEqual([direct.before.map((step) => step.id), direct.after.map((step) => step.id)], [['th'], ['r1']])
  const scripted = aroundChildren([thought, tool('cm', 'codemode', true)], [child('bisect', { call: 'cm' })])
  assert.deepStrictEqual(
    scripted.before.map((step) => step.id),
    ['th', 'cm'],
  )
  assert.deepStrictEqual(aroundChildren(steps, []).before, steps)
})

it('the returned line waits for every child and spans the first start to the last end', () => {
  const done = (name: string, startedAt: number, endedAt: number) => child(name, { status: 'done', startedAt, endedAt })
  assert.strictEqual(returnedLine([done('a', 0, 10_000), child('b')]), null)
  assert.deepStrictEqual(returnedLine([done('a', 0, 200_000), done('b', 1_000, 680_000), done('c', 2_000, 400_000)]), {
    label: '3 child threads returned',
    duration: '11m 20s',
  })
  assert.strictEqual(
    returnedLine([done('a', 0, 1_000), child('b', { status: 'failed', endedAt: 2_000 })])?.label,
    '1 of 2 child threads returned, 1 failed',
  )
})

it('a working child counts whole seconds, and an ended one shows its run', () => {
  assert.strictEqual(elapsed(child('a'), 131_400), '2m 10s')
  assert.strictEqual(elapsed(child('a'), 1_400), '0s')
  assert.strictEqual(elapsed(child('a', { endedAt: 246_000 }), null), '4m 05s')
  assert.strictEqual(elapsed(child('a', { status: 'queued', startedAt: null }), 9_000), null)
})

it('the cost note names paid models, or says the local ones run for free', () => {
  assert.strictEqual(costNote(['Mercury 3'], ['Laguna S 2.1', 'Qwen3.6-35B-A3B']), 'Mercury 3 · local models $0')
  assert.strictEqual(costNote([], ['Laguna S 2.1']), 'Laguna S 2.1 runs locally')
  assert.strictEqual(costNote([], ['A', 'B']), 'A, B run locally')
  assert.strictEqual(costNote(['Mercury 3'], []), 'Mercury 3')
  assert.strictEqual(costNote([], []), null)
})
