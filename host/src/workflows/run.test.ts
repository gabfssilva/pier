import { WorkflowId, WorkflowRunId } from '@pier/protocol'
import { assert, it } from 'vitest'
import {
  askAnswered,
  askOpened,
  finished,
  interrupted,
  keepRuns,
  lineOf,
  newRun,
  overBudget,
  rowAdded,
  rowChanged,
  rowMarked,
  statusOf,
  stepEnded,
  stepStarted,
  WAITING_FOR_SLOT,
} from './run.ts'

const run = newRun({
  id: WorkflowRunId.make('r1'),
  workflowId: WorkflowId.make('/p/.pi/workflows/review-changes.ts'),
  workflow: 'review-changes',
  number: 14,
  workspace: { path: '/p', name: 'p', color: 'coral' },
  cwd: '/p',
  origin: { title: 'Run now', detail: null, source: null, by: 'you' },
  startedAt: 0,
  budget: { minutes: 30, tokens: 200_000, turns: null },
  steps: [{ title: 'Review', threads: true }, { title: 'Report', detail: 'Writes the review' }, { ask: 'Post?' }],
})

it('a run follows its declared steps, and a step it did not declare joins at the end', () => {
  const started = stepStarted(run, 'Review', 10)
  assert.deepStrictEqual(
    started.steps.map((step) => [step.title, step.status]),
    [
      ['Review', 'running'],
      ['Report', 'pending'],
      ['Post?', 'pending'],
    ],
  )
  const extra = stepStarted(started, 'Cleanup', 20)
  assert.deepStrictEqual(extra.steps.at(-1)?.title, 'Cleanup')
})

it('rows wait for a slot, run, and end with the note or badge the workflow marked', () => {
  const queued = rowAdded(stepStarted(run, 'Review', 10), 'Review', { id: 'r1', label: 'tests', model: 'Laguna S 2.1' })
  assert.deepStrictEqual(queued.steps[0]?.rows[0]?.note, WAITING_FOR_SLOT)
  const working = rowChanged(queued, 'r1', (row) => ({ ...row, status: 'running', note: 'Checking' }))
  const marked = rowMarked(
    rowChanged(working, 'r1', (row) => ({ ...row, status: 'done', note: null })),
    'r1',
    'Confirmed',
    'done',
  )
  assert.deepStrictEqual(marked.steps[0]?.rows[0]?.badge, { text: 'Confirmed', tone: 'done' })
  assert.deepStrictEqual(rowMarked(marked, 'r1', '2 findings', null).steps[0]?.rows[0]?.note, '2 findings')
})

it('an ask waits for the user and the run needs them until it is answered', () => {
  const { run: asking, index } = askOpened(
    run,
    { title: 'Post?', detail: 'Posts it', approve: 'Approve', skip: 'Skip' },
    5,
  )
  assert.strictEqual(index, 2)
  assert.strictEqual(statusOf(asking), 'needs-you')
  const answered = askAnswered(asking, index, false, 9)
  assert.strictEqual(answered.steps[2]?.ask?.answer, 'skipped')
  assert.strictEqual(statusOf(answered), 'running')
})

it('a failed run marks what was working, skips what it never reached, and names the step', () => {
  const working = rowAdded(stepStarted(run, 'Review', 10), 'Review', { id: 'r1', label: 'tests', model: null })
  const failed = finished(working, { _tag: 'Failed', error: 'boom', step: null }, 50)
  assert.deepStrictEqual(
    failed.steps.map((step) => step.status),
    ['failed', 'skipped', 'skipped'],
  )
  assert.strictEqual(failed.steps[0]?.rows[0]?.status, 'failed')
  assert.strictEqual(lineOf(failed).line, 'Failed at Review')
  const done = finished(
    stepEnded(stepStarted(run, 'Review', 1), 'Review', null, 2),
    { _tag: 'Done', summary: '2 confirmed' },
    3,
  )
  assert.strictEqual(lineOf(done).line, '2 confirmed')
})

it('a run the host stopped during fails with that reason', () => {
  const stopped = interrupted(stepStarted(run, 'Review', 10), 99)
  assert.strictEqual(stopped.status, 'failed')
  assert.strictEqual(stopped.failedAt, 'Review')
  assert.strictEqual(interrupted(stopped, 100), stopped)
})

it('a run stops at its minutes or tokens', () => {
  assert.strictEqual(overBudget(run, 29 * 60_000), null)
  assert.strictEqual(overBudget(run, 30 * 60_000), '30 min')
  assert.strictEqual(overBudget({ ...run, usage: { tokens: 200_000, cost: 0 } }, 0), '200,000 tokens')
})

it('each workflow keeps its newest runs', () => {
  const other = { ...run, id: WorkflowRunId.make('o'), workflowId: WorkflowId.make('/p/.pi/workflows/other.ts') }
  const runs = [1, 2, 3].map((n) => ({ ...run, id: WorkflowRunId.make(`r${n}`) }))
  assert.deepStrictEqual(
    keepRuns(
      [runs[0], other, runs[1], runs[2]].flatMap((each) => (each === undefined ? [] : [each])),
      2,
    ).map((each) => each.id),
    ['r1', 'o', 'r2'],
  )
})
