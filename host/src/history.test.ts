import type { Step, Turn } from '@pier/protocol'
import { ThreadId } from '@pier/protocol'
import { assert, it } from 'vitest'
import { buildHistory, totalsOf } from './history.ts'

function turn(id: string, entryId: string | null, prompt: string, steps: readonly Step[] = []): Turn {
  return {
    id,
    entryId,
    prompt,
    attachments: [],
    steered: false,
    steps,
    answer: '',
    status: 'done',
    error: null,
    model: null,
    provider: null,
    startedAt: Number(id.slice(1)),
    durationMs: 1,
  }
}

const usage = { input: 1, output: 2, cost: 0, contextPercent: null }

it('the rail lists prompts with their checkpoints and compactions, and forks after the prompt they share last', () => {
  const turns = [
    turn('t1', 'u1', 'first', [{ _tag: 'Checkpoint', id: 'refs/pier/checkpoints/s/1', files: 2 }]),
    turn('t2', 'u2', 'second'),
    turn('t3', 'u3', 'third', [{ _tag: 'Compacted', id: 'c1', tokensBefore: 9000 }]),
  ]
  const forks = [
    { threadId: ThreadId.make('f1'), title: 'Try B', createdAt: 50, promptIds: ['u1', 'x9'] },
    { threadId: ThreadId.make('f0'), title: 'From scratch', createdAt: 60, promptIds: [] },
  ]
  const history = buildHistory(turns, forks, [], { usage, paidModels: ['Big Model'], localModels: [], childThreads: 0 })
  assert.deepStrictEqual(
    history.nodes.map((node) => `${node._tag}:${node.id}`),
    [
      'Fork:fork-f0',
      'Prompt:u1',
      'Checkpoint:refs/pier/checkpoints/s/1',
      'Fork:fork-f1',
      'Prompt:u2',
      'Prompt:u3',
      'Compacted:c1',
    ],
  )
  const compacted = history.nodes.at(-1)
  assert.strictEqual(compacted?._tag === 'Compacted' && compacted.turns, 3)
  assert.deepStrictEqual([history.paidModels, history.childThreads], [['Big Model'], 0])
})

it('child threads follow the steps of the turn whose call started them', () => {
  const tool = (id: string): Step => ({
    _tag: 'Tool',
    id,
    name: 'agent',
    summary: '',
    status: 'done',
    startedAt: null,
    durationMs: null,
    output: '',
    edit: null,
    script: null,
    view: null,
  })
  const turns = [turn('t1', 'u1', 'first'), turn('t5', 'u2', 'second', [tool('call-a')])]
  const child = (id: string, call: string | null, createdAt: number) => ({
    threadId: ThreadId.make(id),
    title: id,
    status: 'done' as const,
    call,
    createdAt,
  })
  const totals = { usage, paidModels: [], localModels: [], childThreads: 2 }
  const history = buildHistory(turns, [], [child('bisect', 'call-a', 9), child('early', null, 2)], totals)
  assert.deepStrictEqual(
    history.nodes.map((node) => `${node._tag}:${node.id}`),
    ['Prompt:u1', 'Child:child-early', 'Prompt:u2', 'Child:child-bisect'],
  )
})

it('the totals add the usage of child threads and name paid and local models apart', () => {
  const spend = (cost: number, paid: readonly string[], models: readonly string[]) => ({
    usage: { input: 10, output: 1, cost },
    paid: new Set(paid),
    models: new Set(models),
  })
  const names: Record<string, { name: string; local: boolean }> = {
    'inception/mercury-3': { name: 'Mercury 3', local: false },
    'omlx/laguna': { name: 'Laguna S 2.1', local: true },
    'omlx/qwen': { name: 'Qwen3.6-35B-A3B', local: true },
    'free/remote': { name: 'Free Remote', local: false },
  }
  const model = (key: string) => names[key] ?? { name: key, local: false }
  const totals = totalsOf(
    spend(0, [], ['omlx/laguna', 'free/remote']),
    12,
    [spend(0, [], ['omlx/qwen']), spend(0.04, ['inception/mercury-3'], ['inception/mercury-3', 'omlx/laguna'])],
    model,
  )
  assert.deepStrictEqual(totals, {
    usage: { input: 30, output: 3, cost: 0.04, contextPercent: 12 },
    paidModels: ['Mercury 3'],
    localModels: ['Laguna S 2.1', 'Qwen3.6-35B-A3B'],
    childThreads: 2,
  })
})
