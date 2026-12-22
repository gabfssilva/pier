import { assert, it } from '@effect/vitest'
import type { Trigger, Workflow, WorkflowStep } from '@pier/protocol'
import { TriggerId, WorkflowId } from '@pier/protocol'
import {
  codeSpans,
  formatBudget,
  formatElapsed,
  formatLastRun,
  formatNextRun,
  formatRunAt,
  formatRunDay,
  formatUsage,
  stepLine,
  workflowStarts,
} from './workflows.ts'

const at = (local: string) => new Date(local).getTime()
const now = at('2026-12-07T14:10:00')

it('budgets and usage read as the boards write them', () => {
  assert.strictEqual(formatBudget({ minutes: 30, tokens: 200_000, turns: null }), '30 min · 200k tokens')
  assert.strictEqual(formatBudget({ minutes: 10, tokens: null, turns: 15 }), '15 turns · 10 min')
  assert.strictEqual(formatBudget({ minutes: null, tokens: null, turns: null }), null)
  assert.strictEqual(formatUsage(67_040), '67.0k')
  assert.strictEqual(formatUsage(0), '0')
  assert.strictEqual(formatElapsed(88_000), '1m 28s')
  assert.strictEqual(formatElapsed(52_400), '52s')
})

it('run times read as the rows and histories write them', () => {
  assert.strictEqual(formatLastRun(at('2026-12-07T07:30:00'), now), 'Today 07:30')
  assert.strictEqual(formatLastRun(at('2026-12-06T21:00:00'), now), 'Yesterday 21:00')
  assert.strictEqual(formatLastRun(at('2026-12-04T16:02:00'), now), 'Fri 16:02')
  assert.strictEqual(formatLastRun(at('2026-11-30T16:02:00'), now), 'Nov 30')
  assert.strictEqual(formatRunAt(at('2026-12-06T07:30:00'), now), 'Sun, Dec 6 07:30')
  assert.strictEqual(formatRunDay(at('2026-12-04T10:00:00'), now), 'Fri')
  assert.strictEqual(formatRunDay(at('2026-12-01T10:00:00'), now), 'Dec 1')
})

it('next runs name the day, how far it is, and the time in the trigger zone', () => {
  const zone = 'America/Sao_Paulo'
  const from = new Date('2026-12-07T14:10:00-03:00').getTime()
  assert.deepStrictEqual(formatNextRun(new Date('2026-12-08T07:30:00-03:00').getTime(), from, zone), {
    day: 'Tue, Dec 8',
    relative: 'tomorrow',
    time: '07:30',
  })
  assert.strictEqual(formatNextRun(new Date('2026-12-10T07:30:00-03:00').getTime(), from, zone).relative, 'in 3 days')
})

const step = (fields: Partial<WorkflowStep>): WorkflowStep => ({
  title: 'Review',
  kind: 'step',
  note: null,
  threads: true,
  status: 'running',
  startedAt: 0,
  endedAt: null,
  rows: [],
  ask: null,
  ...fields,
})
const row = (id: string, model: string | null) => ({
  id,
  label: id,
  status: 'done' as const,
  note: null,
  badge: null,
  threadId: null,
  model,
})

it('a step reads as what it does, or how many threads it started, then their model', () => {
  const rows = [row('a', 'Laguna S 2.1'), row('b', 'Laguna S 2.1'), row('c', 'Laguna S 2.1')]
  assert.strictEqual(stepLine(step({ rows })), '3 child threads · Laguna S 2.1')
  assert.strictEqual(stepLine(step({ note: 'Fan-out per finding', rows })), 'Fan-out per finding · Laguna S 2.1')
  assert.strictEqual(stepLine(step({ note: 'Writes the review' })), 'Writes the review')
  assert.strictEqual(stepLine(step({})), null)
})

it('a workflow lists what starts it, or the palette', () => {
  const workflow: Workflow = {
    id: WorkflowId.make('/g/.pi/workflows/review-changes.ts'),
    name: 'review-changes',
    workspace: { path: '/g', name: 'g', color: 'coral' },
    source: '.pi/workflows/review-changes.ts',
    outline: [],
    budget: { minutes: null, tokens: null, turns: null },
    error: null,
    runs: [],
  }
  const trigger = (source: Trigger['source']): Trigger => ({
    id: TriggerId.make(`/g#${source._tag}`),
    name: source._tag,
    source,
    action: { _tag: 'Workflow', id: workflow.id, name: workflow.name },
    workspace: null,
    enabled: true,
    missedRuns: 'skip',
    loopGuard: true,
    budget: { minutes: null, tokens: null, turns: null },
    timezone: 'UTC',
    nextRuns: [],
    runs: [],
  })
  assert.deepStrictEqual(
    workflowStarts(workflow, [
      trigger({ _tag: 'Git', watching: '.git/refs/remotes' }),
      trigger({ _tag: 'Command', name: 'review' }),
    ]),
    [
      { text: 'Branch pushed', code: false },
      { text: '/review', code: true },
    ],
  )
  assert.deepStrictEqual(workflowStarts(workflow, []), [{ text: 'Manual', code: false }])
  assert.deepStrictEqual(codeSpans('comments on `fix/list-prefix`.'), [
    { text: 'comments on ', code: false },
    { text: 'fix/list-prefix', code: true },
    { text: '.', code: false },
  ])
})
