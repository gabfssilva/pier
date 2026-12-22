import type {
  BadgeTone,
  Budget,
  RunLine,
  RunOrigin,
  RunStatus,
  StepRow,
  WorkflowId,
  WorkflowRun,
  WorkflowRunId,
  WorkflowStep,
  Workspace,
} from '@pier/protocol'
import type { DeclaredStep } from './wire.ts'

/** How a run ended, from the workflow or from the host. */
export type Outcome =
  | { readonly _tag: 'Done'; readonly summary: string | null }
  | { readonly _tag: 'Failed'; readonly error: string; readonly step: string | null }

export const WAITING_FOR_SLOT = 'Queued'

export function newRun(fields: {
  readonly id: WorkflowRunId
  readonly workflowId: WorkflowId
  readonly workflow: string
  readonly number: number
  readonly workspace: Workspace
  readonly cwd: string
  readonly origin: RunOrigin
  readonly startedAt: number
  readonly budget: Budget
  readonly steps: readonly DeclaredStep[]
}): WorkflowRun {
  const { steps, ...rest } = fields
  return {
    ...rest,
    status: 'running',
    endedAt: null,
    summary: null,
    error: null,
    failedAt: null,
    usage: { tokens: 0, cost: 0 },
    steps: outlineOf(steps),
  }
}

/** Declared steps as a run that has not reached them shows them. */
export function outlineOf(steps: readonly DeclaredStep[]): readonly WorkflowStep[] {
  return steps.map((step) =>
    'ask' in step
      ? pending(step.ask, 'ask', step.detail ?? null, false)
      : pending(step.title, 'step', step.detail ?? null, step.threads ?? false),
  )
}

/** The outline the file declares when the run starts, unless a step already began. */
export function withOutline(run: WorkflowRun, steps: readonly DeclaredStep[], budget: Budget): WorkflowRun {
  return run.steps.some((step) => step.status !== 'pending') ? run : { ...run, steps: outlineOf(steps), budget }
}

export function stepStarted(run: WorkflowRun, title: string, now: number): WorkflowRun {
  const index = run.steps.findIndex((step) => step.title === title && step.kind === 'step' && step.status === 'pending')
  const started = { status: 'running', startedAt: now } as const
  return index === -1
    ? { ...run, steps: [...run.steps, { ...pending(title, 'step', null, false), ...started }] }
    : withStep(run, index, (step) => ({ ...step, ...started }))
}

export function stepNoted(run: WorkflowRun, title: string, text: string): WorkflowRun {
  return withStep(run, activeStep(run, title), (step) => ({ ...step, note: text }))
}

export function stepEnded(run: WorkflowRun, title: string, error: string | null, now: number): WorkflowRun {
  return withStep(run, activeStep(run, title), (step) => ({
    ...step,
    status: error === null ? 'done' : 'failed',
    endedAt: now,
  }))
}

export function rowAdded(run: WorkflowRun, title: string, row: Pick<StepRow, 'id' | 'label' | 'model'>): WorkflowRun {
  const index = activeStep(run, title)
  const added: StepRow = { ...row, status: 'queued', note: WAITING_FOR_SLOT, badge: null, threadId: null }
  return index === -1
    ? { ...run, steps: [...run.steps, { ...pending(title, 'step', null, true), rows: [added] }] }
    : withStep(run, index, (step) => ({ ...step, rows: [...step.rows, added] }))
}

export function rowChanged(run: WorkflowRun, id: string, f: (row: StepRow) => StepRow): WorkflowRun {
  return {
    ...run,
    steps: run.steps.map((step) =>
      step.rows.some((row) => row.id === id)
        ? { ...step, rows: step.rows.map((row) => (row.id === id ? f(row) : row)) }
        : step,
    ),
  }
}

export function rowMarked(run: WorkflowRun, id: string, text: string, tone: BadgeTone | null): WorkflowRun {
  return rowChanged(run, id, (row) =>
    tone === null ? { ...row, note: text, badge: null } : { ...row, note: null, badge: { text, tone } },
  )
}

/** The ask `title` waits for the user; its index, to answer it by. */
export function askOpened(
  run: WorkflowRun,
  ask: { readonly title: string; readonly detail: string | null; readonly approve: string; readonly skip: string },
  now: number,
): { readonly run: WorkflowRun; readonly index: number } {
  const declared = run.steps.findIndex(
    (step) => step.title === ask.title && step.kind === 'ask' && step.status === 'pending',
  )
  const index = declared === -1 ? run.steps.length : declared
  const base = run.steps[declared] ?? pending(ask.title, 'ask', null, false)
  const step: WorkflowStep = {
    ...base,
    note: ask.detail ?? base.note,
    status: 'needs-you',
    startedAt: now,
    ask: { approve: ask.approve, skip: ask.skip, answer: null, answeredAt: null },
  }
  const steps = declared === -1 ? [...run.steps, step] : run.steps.toSpliced(index, 1, step)
  return { run: { ...run, steps }, index }
}

export function askAnswered(run: WorkflowRun, index: number, approved: boolean, now: number): WorkflowRun {
  return withStep(run, index, (step) =>
    step.ask === null || step.ask.answer !== null
      ? step
      : {
          ...step,
          status: 'done',
          endedAt: now,
          ask: { ...step.ask, answer: approved ? 'approved' : 'skipped', answeredAt: now },
        },
  )
}

/** The run ends: steps it never reached are skipped, and a failure marks what was still working. */
export function finished(run: WorkflowRun, outcome: Outcome, now: number): WorkflowRun {
  const failed = outcome._tag === 'Failed'
  const steps = run.steps.map((step): WorkflowStep => {
    const rows = step.rows.map(
      (row): StepRow =>
        row.status === 'done' || row.status === 'failed' ? row : { ...row, status: 'failed', note: 'Stopped' },
    )
    switch (step.status) {
      case 'pending':
        return { ...step, status: 'skipped' }
      case 'running':
      case 'needs-you':
        return { ...step, rows, status: failed ? 'failed' : 'done', endedAt: now }
      default:
        return step
    }
  })
  return {
    ...run,
    steps,
    status: failed ? 'failed' : 'done',
    endedAt: now,
    summary: outcome._tag === 'Done' ? outcome.summary : null,
    error: failed ? outcome.error : null,
    failedAt: failed ? (outcome.step ?? steps.find((step) => step.status === 'failed')?.title ?? null) : null,
  }
}

/** Running, or waiting for the user when an ask or one of its threads does. */
export function statusOf(run: WorkflowRun): RunStatus {
  if (run.status === 'done' || run.status === 'failed') return run.status
  const waiting = run.steps.some(
    (step) => step.status === 'needs-you' || step.rows.some((row) => row.status === 'needs-you'),
  )
  return waiting ? 'needs-you' : 'running'
}

export function lineOf(run: WorkflowRun): RunLine {
  return { id: run.id, number: run.number, status: run.status, line: describeRun(run), startedAt: run.startedAt }
}

function describeRun(run: WorkflowRun): string {
  switch (run.status) {
    case 'running':
      return 'Running'
    case 'needs-you':
      return 'Needs you'
    case 'done':
      return run.summary ?? 'Done'
    case 'failed':
      return run.failedAt === null ? (run.error ?? 'Failed') : `Failed at ${run.failedAt}`
  }
}

function pending(title: string, kind: WorkflowStep['kind'], note: string | null, threads: boolean): WorkflowStep {
  return { title, kind, note, threads, status: 'pending', startedAt: null, endedAt: null, rows: [], ask: null }
}

/** The step `title` that is working, else the latest step of that title; -1 when there is none. */
function activeStep(run: WorkflowRun, title: string): number {
  const working = run.steps.findLastIndex(
    (step) => step.title === title && (step.status === 'running' || step.status === 'needs-you'),
  )
  return working === -1 ? run.steps.findLastIndex((step) => step.title === title) : working
}

function withStep(run: WorkflowRun, index: number, f: (step: WorkflowStep) => WorkflowStep): WorkflowRun {
  const step = run.steps[index]
  return step === undefined ? run : { ...run, steps: run.steps.toSpliced(index, 1, f(step)) }
}

/** What the run went past, as `Stopped at its budget: …` names it; null while it is within its budget. */
export function overBudget(run: WorkflowRun, now: number): string | null {
  const { minutes, tokens } = run.budget
  if (minutes !== null && now - run.startedAt >= minutes * 60_000) return `${minutes} min`
  if (tokens !== null && run.usage.tokens >= tokens) return `${tokens.toLocaleString('en-US')} tokens`
  return null
}

/** Runs newest first, with the oldest beyond `kept` of each workflow dropped. */
export function keepRuns(runs: readonly WorkflowRun[], kept: number): readonly WorkflowRun[] {
  const counts = new Map<string, number>()
  return runs.filter((run) => {
    const count = (counts.get(run.workflowId) ?? 0) + 1
    counts.set(run.workflowId, count)
    return count <= kept
  })
}

export const HOST_STOPPED = 'pier stopped during the run'

/** A run the host was running when it stopped, which nothing finishes any more. */
export function interrupted(run: WorkflowRun, now: number): WorkflowRun {
  if (run.status === 'done' || run.status === 'failed') return run
  const step = run.steps.find((candidate) => candidate.status === 'running' || candidate.status === 'needs-you')
  return finished(run, { _tag: 'Failed', error: HOST_STOPPED, step: step?.title ?? null }, now)
}
