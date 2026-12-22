import type {
  BadgeTone,
  Budget,
  RunStatus,
  Trigger,
  TriggerRunStatus,
  TriggerSource,
  Workflow,
  WorkflowRun,
  WorkflowRunId,
  WorkflowStep,
  WorkflowsBoard,
} from '@pier/protocol'
import { Effect, Option, Schedule, Stream } from 'effect'
import { AsyncResult, Atom } from 'effect/reactivity'
import { HostClient } from './HostClient.ts'

const reconnect = Schedule.spaced('1 second')

/** Workflows and triggers, kept current by the host; reconnects when the host comes back. */
export const workflowsBoardAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchWorkflows', undefined)))).pipe(
    Stream.retry(reconnect),
  ),
)

/** How many workflow runs and prompt runs are working or waiting for the user, for the sidebar's `N running`. */
export const runningCountAtom = Atom.make((get) =>
  Option.match(AsyncResult.value(get(workflowsBoardAtom)), {
    onNone: () => 0,
    onSome: (board: WorkflowsBoard) => board.running,
  }),
)

/** A watched run: as the host has it, or gone from the history. */
export type RunState =
  | { readonly _tag: 'Loading' }
  | { readonly _tag: 'Missing'; readonly message: string }
  | { readonly _tag: 'Ready'; readonly run: WorkflowRun }

export const workflowRunAtom = Atom.family((runId: WorkflowRunId) =>
  HostClient.runtime.atom(
    Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchWorkflowRun', { runId })))).pipe(
      Stream.map((run): RunState => ({ _tag: 'Ready', run })),
      Stream.catchTag('WorkflowError', (error) =>
        Stream.succeed<RunState>({ _tag: 'Missing', message: error.message }),
      ),
      Stream.retry(reconnect),
    ),
    { initialValue: { _tag: 'Loading' } },
  ),
)

export const workflowsCommand = {
  runWorkflow: HostClient.mutation('RunWorkflow'),
  runTrigger: HostClient.mutation('RunTrigger'),
  setEnabled: HostClient.mutation('SetTriggerEnabled'),
  setMissedRuns: HostClient.mutation('SetMissedRuns'),
  setLoopGuard: HostClient.mutation('SetLoopGuard'),
  answerAsk: HostClient.mutation('AnswerWorkflowAsk'),
  openSource: HostClient.mutation('OpenWorkflowSource'),
} as const

export const WORKFLOWS_HREF = '/workflows'
export const TRIGGERS_HREF = '/workflows/triggers'

export function workflowHref(workflow: string, run: string | null): string {
  const query = `workflow=${encodeURIComponent(workflow)}`
  return `${WORKFLOWS_HREF}?${run === null ? query : `${query}&run=${encodeURIComponent(run)}`}`
}

export function triggerHref(trigger: string): string {
  return `${TRIGGERS_HREF}?trigger=${encodeURIComponent(trigger)}`
}

/** A piece of a line, in the UI font or as code. */
export type Span = { readonly text: string; readonly code: boolean }

/** What a trigger's event is called where its workflow is listed: `Branch pushed`, `/review`. */
export function eventLabel(source: TriggerSource): Span {
  switch (source._tag) {
    case 'Cron':
      return { text: source.schedule, code: false }
    case 'Git':
      return { text: 'Branch pushed', code: false }
    case 'Webhook':
      return { text: `Webhook ${source.name}`, code: false }
    case 'File':
      return { text: source.glob, code: true }
    case 'Settled':
      return { text: 'Thread settled', code: false }
    case 'Command':
      return { text: `/${source.name}`, code: true }
  }
}

/** What starts a workflow: its triggers' events, or `Manual` when none does. */
export function workflowStarts(workflow: Workflow, triggers: readonly Trigger[]): readonly Span[] {
  const labels = triggers.flatMap((trigger) =>
    trigger.action._tag === 'Workflow' && trigger.action.id === workflow.id ? [eventLabel(trigger.source)] : [],
  )
  return labels.length === 0 ? [{ text: 'Manual', code: false }] : labels
}

/** `30 min · 200k tokens`, `15 turns · 10 min`; null when nothing limits the run. */
export function formatBudget(budget: Budget): string | null {
  const parts = [
    budget.turns === null ? null : `${budget.turns} turns`,
    budget.minutes === null ? null : `${budget.minutes} min`,
    budget.tokens === null ? null : `${compactTokens(budget.tokens)} tokens`,
  ].flatMap((part) => (part === null ? [] : [part]))
  return parts.length === 0 ? null : parts.join(' · ')
}

/** `200k`, `1.5M`. */
function compactTokens(count: number): string {
  if (count < 1000) return `${count}`
  if (count < 1_000_000) return `${Math.round((count / 1000) * 10) / 10}k`
  return `${Math.round((count / 1_000_000) * 10) / 10}M`
}

/** Tokens a run used: `0`, `67.0k`. */
export function formatUsage(tokens: number): string {
  return tokens === 0 ? '0' : tokens < 1000 ? `${tokens}` : `${(tokens / 1000).toFixed(1)}k`
}

/** How much of its budget a run used, 0 to 100: the larger of its time and its tokens. */
export function budgetUsed(run: WorkflowRun, now: number): number {
  const end = run.endedAt ?? now
  const time = run.budget.minutes === null ? 0 : (end - run.startedAt) / (run.budget.minutes * 60_000)
  const tokens = run.budget.tokens === null ? 0 : run.usage.tokens / run.budget.tokens
  return Math.round(Math.min(1, Math.max(time, tokens)) * 100)
}

/** The line under a step's title: what it does, else how many threads it started; then their model. */
export function stepLine(step: WorkflowStep): string | null {
  const models = [...new Set(step.rows.flatMap((row) => (row.model === null ? [] : [row.model])))]
  const what = step.note ?? (step.rows.length === 0 ? null : `${step.rows.length} child threads`)
  const parts = [what, models.length === 1 ? models[0] : null].flatMap((part) =>
    part === null || part === undefined ? [] : [part],
  )
  return parts.length === 0 ? null : parts.join(' · ')
}

/** `48s`, `1m 04s`, `1h 05m`. */
export function formatElapsed(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ${pad(seconds % 60)}s`
  return `${Math.floor(seconds / 3600)}h ${pad(Math.floor((seconds % 3600) / 60))}m`
}

/** How long a step has run, or ran; empty before it starts. */
export function stepTime(step: WorkflowStep, now: number): string {
  return step.startedAt === null ? '' : formatElapsed((step.endedAt ?? now) - step.startedAt)
}

/** A trigger's latest run on its row: `Today 07:30`, `Yesterday 21:00`, `Fri 16:02`, `Dec 1`. */
export function formatLastRun(at: number, now: number): string {
  const days = daysBetween(at, now)
  if (days === 0) return `Today ${formatClock(at)}`
  if (days === 1) return `Yesterday ${formatClock(at)}`
  if (days < 6) return `${new Date(at).toLocaleDateString('en-US', { weekday: 'short' })} ${formatClock(at)}`
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** A run in a trigger's history: `Today 07:30`, `Sun, Dec 6 07:30`. */
export function formatRunAt(at: number, now: number): string {
  return daysBetween(at, now) === 0 ? `Today ${formatClock(at)}` : `${dayName(at)} ${formatClock(at)}`
}

/** A run in a workflow's recent runs: `14:02` today, `Fri` within five days, `Dec 1` before. */
export function formatRunDay(at: number, now: number): string {
  const days = daysBetween(at, now)
  if (days === 0) return formatClock(at)
  if (days < 6) return new Date(at).toLocaleDateString('en-US', { weekday: 'short' })
  return new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}

/** When a run started, for its details: `14:02` today, `Fri 14:02` this week, `Dec 1 14:02` before. */
export function formatStarted(at: number, now: number): string {
  const days = daysBetween(at, now)
  if (days === 0) return formatClock(at)
  if (days < 6) return `${new Date(at).toLocaleDateString('en-US', { weekday: 'short' })} ${formatClock(at)}`
  return `${new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} ${formatClock(at)}`
}

/** A cron time ahead, in the trigger's zone: `Tue, Dec 8`, `tomorrow`, `07:30`. */
export function formatNextRun(
  at: number,
  now: number,
  timeZone: string,
): { readonly day: string; readonly relative: string; readonly time: string } {
  const dayOf = (time: number) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(time)
  const days = Math.round((Date.parse(dayOf(at)) - Date.parse(dayOf(now))) / 86_400_000)
  return {
    day: new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone }).format(at),
    relative: days === 0 ? 'today' : days === 1 ? 'tomorrow' : `in ${days} days`,
    time: new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(
      at,
    ),
  }
}

export function formatClock(at: number): string {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function dayName(at: number): string {
  return new Date(at).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

/** Calendar days from `at` to `now`, in local time. */
function daysBetween(at: number, now: number): number {
  const start = (time: number) => {
    const date = new Date(time)
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  }
  return Math.round((start(now) - start(at)) / 86_400_000)
}

function pad(value: number): string {
  return `${value}`.padStart(2, '0')
}

export type Badge = { readonly label: string; readonly tone: BadgeTone }

/** The badge of a workflow run's status. */
export const RUN_BADGES = {
  running: { label: 'Running', tone: 'working' },
  'needs-you': { label: 'Needs you', tone: 'needs' },
  done: { label: 'Done', tone: 'done' },
  failed: { label: 'Failed', tone: 'failed' },
} as const satisfies Record<RunStatus, Badge>

/** The badge of a run in a history, where a finished run is quiet. */
export const HISTORY_BADGES = {
  running: { label: 'Running', tone: 'working' },
  'needs-you': { label: 'Needs you', tone: 'needs' },
  done: { label: 'Done', tone: 'neutral' },
  failed: { label: 'Failed', tone: 'failed' },
  missed: { label: 'Missed', tone: 'neutral' },
  skipped: { label: 'Skipped', tone: 'neutral' },
} as const satisfies Record<TriggerRunStatus, Badge>

/** The DS badge class of a tone. */
export function badgeClass(tone: BadgeTone): string {
  return tone === 'neutral' ? 'pd-badge' : `pd-badge pd-badge-${tone}`
}

/** Text with `code` spans, as an ask's detail writes a branch name. */
export function codeSpans(text: string): readonly Span[] {
  return text
    .split('`')
    .map((part, index) => ({ text: part, code: index % 2 === 1 }))
    .filter((part) => part.text !== '')
}
