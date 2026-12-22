import { assert, it } from '@effect/vitest'
import {
  callDuration,
  codeLines,
  editedFiles,
  reasoningSummary,
  retryLabel,
  scriptRows,
  scriptSummary,
  segmentSteps,
  stepLabel,
  stepState,
  type ToolStep,
  totalDuration,
  type WorkInput,
  type WorkStep,
} from './timeline.ts'

function tool(id: string, status: ToolStep['status'], durationMs: number | null = 1000): ToolStep {
  return {
    _tag: 'Tool',
    id,
    name: 'bash',
    summary: 'ls',
    status,
    startedAt: null,
    durationMs,
    output: '',
    edit: null,
    script: null,
    view: null,
  }
}

function edit(id: string, path: string, added: number, removed: number, status: ToolStep['status'] = 'done'): ToolStep {
  return { ...tool(id, status), name: 'edit', summary: path, edit: { path, added, removed } }
}

function script(status: ToolStep['status'], writing: boolean, returnedBytes: number | null): ToolStep {
  const calls = Array.from({ length: 31 }, (_, index) => ({
    id: `s/${index + 1}`,
    name: 'bash',
    status: status === 'running' && index >= 9 ? ('running' as const) : ('done' as const),
  }))
  return { ...tool('s', status), name: 'codemode', script: { code: '', writing, calls, returnedBytes } }
}

function onlyWork(steps: readonly WorkInput[]): readonly WorkStep[] {
  const [segment] = segmentSteps(steps)
  return segment?._tag === 'Work' ? segment.steps : []
}

it('consecutive tool calls are one step, and a thought is a step of its own', () => {
  const steps = onlyWork([
    { _tag: 'Thought', id: 't1', text: 'hm', durationMs: 900, streaming: false },
    tool('a', 'done'),
    tool('b', 'done'),
  ])
  assert.deepStrictEqual(
    steps.map((step) => step._tag),
    ['Thought', 'Tools'],
  )
  const tools = steps[1]
  assert.strictEqual(tools?._tag === 'Tools' ? tools.calls.length : 0, 2)
})

it('edits group apart from other calls, and a script is a step of its own', () => {
  const steps = onlyWork([
    tool('a', 'done'),
    edit('b', 'src/a.ts', 3, 1),
    edit('c', 'src/b.ts', 2, 0),
    script('done', false, 1200),
    tool('d', 'done'),
  ])
  assert.deepStrictEqual(
    steps.map((step) => step._tag),
    ['Tools', 'Edits', 'Codemode', 'Tools'],
  )
})

it('a note ends the timeline and the work after it starts a new one', () => {
  const steps: readonly WorkInput[] = [
    tool('a', 'done'),
    { _tag: 'Note', id: 'n1', text: 'Now the tests.' },
    tool('b', 'done'),
  ]
  assert.deepStrictEqual(
    segmentSteps(steps).map((segment) => segment._tag),
    ['Work', 'Prose', 'Work'],
  )
})

it('a run of tools reads as running while one call runs, then as what it ran', () => {
  const running: WorkStep = { _tag: 'Tools', id: 'a', calls: [tool('a', 'done'), tool('b', 'running', null)] }
  assert.strictEqual(stepState(running, true), 'working')
  assert.strictEqual(stepLabel(running, 'working'), 'Running 2 tools')

  const done: WorkStep = { _tag: 'Tools', id: 'a', calls: [tool('a', 'done'), tool('b', 'failed', 1100)] }
  assert.strictEqual(stepState(done, false), 'failed')
  assert.strictEqual(stepLabel(done, 'failed'), 'Ran 2 tools, 1 failed')
  assert.strictEqual(totalDuration(done._tag === 'Tools' ? done.calls : [], null), '2.1s')
})

it('a running call counts whole seconds from its start, and the run total counts with it', () => {
  const call = { ...tool('b', 'running', null), startedAt: 10_000 }
  assert.strictEqual(callDuration(call, 17_900), 7_000)
  assert.strictEqual(callDuration(call, null), null)
  assert.strictEqual(callDuration(tool('c', 'running', null), 17_900), null)
  assert.strictEqual(totalDuration([tool('a', 'done', 6_200), call], 17_900), '13s')
})

it('a run of edits names the file it is editing, then counts the files it touched', () => {
  const calls = [edit('a', 'src/a.ts', 3, 1), edit('b', 'src/a.ts', 2, 2), edit('c', 'src/b.ts', 1, 0, 'running')]
  const running: WorkStep = { _tag: 'Edits', id: 'a', calls }
  assert.strictEqual(stepLabel(running, 'working'), 'Editing src/b.ts')

  const done: WorkStep = { _tag: 'Edits', id: 'a', calls: calls.map((call) => ({ ...call, status: 'done' })) }
  assert.strictEqual(stepLabel(done, 'done'), 'Edited 2 files')
  assert.deepStrictEqual(editedFiles(calls), [
    { path: 'src/a.ts', added: 5, removed: 3 },
    { path: 'src/b.ts', added: 1, removed: 0 },
  ])
})

it('a thought is thinking only while it streams in a working turn', () => {
  const thought = { _tag: 'Thought', id: 't', text: '', durationMs: null, streaming: true } as const
  const step: WorkStep = { _tag: 'Thought', id: 't', step: thought }
  assert.strictEqual(stepState(step, true), 'working')
  assert.strictEqual(stepState(step, false), 'done')
  assert.strictEqual(stepLabel(step, 'working'), 'Thinking')
})

it('a script says it is being written, then running, then what it called and returned', () => {
  assert.strictEqual(scriptSummary(script('running', true, null)), 'Writing script')
  assert.strictEqual(scriptSummary(script('running', false, null)), 'Running script')
  assert.strictEqual(scriptSummary(script('done', false, 1200)), '31 bash calls, returned 1.2 kB')
  const running = script('running', false, null).script
  assert.deepStrictEqual(
    running === null ? [] : scriptRows(running).map((row) => [row.name, row.done, row.total, row.cells.length]),
    [['bash', 9, 31, 31]],
  )
})

it('a long function in a script folds into its first line', () => {
  const body = Array.from({ length: 14 }, (_, index) => `  const x${index} = { a: "}" }`)
  const code = [
    'const runs = await tools.bash({ command: "ls" });',
    'function compare(jobs, opts) {',
    ...body,
    '}',
    'return compare(runs);',
  ]
  assert.deepStrictEqual(codeLines(code.join('\n')), [
    { number: 1, text: 'const runs = await tools.bash({ command: "ls" });', folded: null, close: '' },
    { number: 2, text: 'function compare(jobs, opts) {', folded: 14, close: '}' },
    { number: 18, text: 'return compare(runs);', folded: null, close: '' },
  ])
  // While pi still writes the function, it stays open.
  assert.strictEqual(codeLines(code.slice(0, 8).join('\n')).length, 8)
})

it('a retry row counts down to its attempt, then says how it ended', () => {
  const step = {
    _tag: 'Retry',
    id: 'r',
    provider: 'openrouter',
    error: '429 Too Many Requests',
    attempt: 2,
    maxAttempts: 3,
    at: 10_000,
    state: 'waiting',
  } as const
  assert.strictEqual(retryLabel(step, 'OpenRouter', 6_100), 'OpenRouter 429. Retry 2 of 3 in 4s')
  assert.strictEqual(retryLabel(step, 'OpenRouter', 10_000), 'Retrying, 2 of 3')
  assert.strictEqual(retryLabel({ ...step, state: 'answered' }, 'OpenRouter', 12_000), 'OpenRouter answered on retry 2')
})

it('reasoning counts every call, a script as one, and adds thinking time to the calls', () => {
  const steps = onlyWork([
    { _tag: 'Thought', id: 't1', text: 'hm', durationMs: 2000, streaming: false },
    tool('a', 'done', 1000),
    tool('b', 'done', 3000),
    edit('e', 'src/a.ts', 1, 0),
    script('done', false, 10),
  ])
  assert.strictEqual(reasoningSummary(steps, null), '4 tool calls · 8s')
})

it('reasoning made only of thinking says only how long it took', () => {
  const steps = onlyWork([{ _tag: 'Thought', id: 't1', text: 'hm', durationMs: 1500, streaming: false }])
  assert.strictEqual(reasoningSummary(steps, null), '1.5s')
})
