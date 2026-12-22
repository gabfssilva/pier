import type { RowStatus, StepRow, StepStatus, ThreadStatus, WorkflowRun, WorkflowStep } from '@pier/protocol'
import { codeSpans, formatClock, type Span, stepLine, stepTime } from '../../state/workflows.ts'
import { StatusIcon } from '../glyphs.tsx'
import { AppLink, threadHref } from '../links.tsx'
import { Present } from '../Present.tsx'
import { useChangedSinceMount } from '../presence.ts'
import { Spans, StatusBadge } from './bits.tsx'

/**
 * A run's flow, top to bottom: what started it, then each step and ask. Without a run it shows the workflow's outline,
 * headed by what starts it.
 */
export function Flow({
  run,
  outline,
  starts,
  now,
  answer,
}: {
  readonly run: WorkflowRun | null
  readonly outline: readonly WorkflowStep[]
  readonly starts: readonly Span[]
  readonly now: number
  readonly answer: (step: number, approved: boolean) => void
}) {
  const steps = run?.steps ?? outline
  const ended = run !== null && (run.status === 'done' || run.status === 'failed')
  return (
    <div className="wf-flow">
      <div className="wf-kind wf-kind-first">Trigger</div>
      <div className="wf-node" data-pending={run === null}>
        <div className="wf-node-head">
          <StepGlyph status={run === null ? 'pending' : 'done'} />
          <span className="wf-node-title">
            {run === null ? (
              <Spans
                spans={starts.flatMap((span, index) => (index === 0 ? [span] : [{ text: ' · ', code: false }, span]))}
              />
            ) : (
              run.origin.title
            )}
          </span>
          {run?.origin.detail == null ? null : <span className="wf-node-meta wf-code">{run.origin.detail}</span>}
        </div>
        {run?.origin.source == null ? null : (
          <div className="wf-node-sub">
            <Spans spans={codeSpans(run.origin.source)} />
          </div>
        )}
      </div>
      {steps.map((step, index) => (
        <div key={index}>
          <div className="wf-gap">
            <span className="wf-line" aria-hidden="true" data-state={lineState(step.status)} />
            <span className="wf-point wf-point-top" aria-hidden="true" />
            <span className="wf-point wf-point-bottom" aria-hidden="true" />
            <span className="wf-kind">{step.kind === 'ask' ? 'Ask' : 'Step'}</span>
          </div>
          {step.kind === 'ask' ? (
            <AskNode step={step} live={!ended && run !== null} onAnswer={(approved) => answer(index, approved)} />
          ) : (
            <StepNode
              step={step}
              before={steps[index - 1]?.title ?? null}
              now={now}
              error={run?.failedAt === step.title ? run.error : null}
            />
          )}
        </div>
      ))}
    </div>
  )
}

function StepNode({
  step,
  before,
  now,
  error,
}: {
  readonly step: WorkflowStep
  readonly before: string | null
  readonly now: number
  readonly error: string | null
}) {
  const line = stepLine(step)
  const pending = step.status === 'pending' || step.status === 'skipped'
  return (
    <div className="wf-node" data-pending={pending}>
      <div className="wf-node-head">
        <StepGlyph status={step.status} />
        <span className="wf-node-title">{step.title}</span>
        <span className="wf-node-meta">{stepTime(step, now)}</span>
      </div>
      {line === null ? null : (
        <div className="wf-node-sub">
          <Spans spans={codeSpans(line)} />
        </div>
      )}
      {error === null ? null : (
        <div className="wf-node-sub wf-node-error pd-up" title={error}>
          {error}
        </div>
      )}
      {step.rows.length > 0 ? (
        <div className="wf-node-rows">
          <Present items={step.rows} keyOf={(row) => row.id}>
            {(row) => <Row row={row} />}
          </Present>
        </div>
      ) : step.threads && step.status === 'pending' && before !== null ? (
        <div className="wf-node-rows">
          <div className="wf-wait wf-kind">Waits for {before}</div>
        </div>
      ) : null}
    </div>
  )
}

function Row({ row }: { readonly row: StepRow }) {
  const content = (
    <>
      <RowGlyph status={row.status} />
      <span className="wf-row-name" data-quiet={row.badge?.tone === 'neutral'}>
        {row.label}
      </span>
      {row.badge === null ? (
        row.note === null ? null : (
          <span className="wf-node-meta">{row.note}</span>
        )
      ) : (
        <StatusBadge badge={{ label: row.badge.text, tone: row.badge.tone }} />
      )}
    </>
  )
  return row.threadId === null ? (
    <div className="wf-node-row">{content}</div>
  ) : (
    <AppLink className="wf-node-row" href={threadHref(row.threadId)} label={`${row.label}: open its thread`}>
      {content}
    </AppLink>
  )
}

function AskNode({
  step,
  live,
  onAnswer,
}: {
  readonly step: WorkflowStep
  readonly live: boolean
  readonly onAnswer: (approved: boolean) => void
}) {
  const ask = step.ask
  const answered = ask?.answer ?? null
  const open = answered === null && (step.status === 'pending' || step.status === 'needs-you')
  const waiting = step.status === 'needs-you' && live
  const justAnswered = useChangedSinceMount(answered)
  return (
    <div className="wf-node" data-pending={step.status === 'pending' || step.status === 'skipped'}>
      <div className="wf-node-head">
        {answered === 'skipped' ? (
          <svg
            className={justAnswered ? 'pd-status wf-skipped pd-pop' : 'pd-status wf-skipped'}
            viewBox="0 0 16 16"
            role="img"
            aria-label="Skipped"
          >
            <circle cx="8" cy="8" r="6" />
            <path d="M5.5 8h5" />
          </svg>
        ) : (
          <StepGlyph status={step.status} />
        )}
        <span className="wf-node-title">{step.title}</span>
        {answered === null || ask === null ? null : (
          <span className="wf-node-meta pd-up">
            {answered === 'approved' ? 'Approved' : 'Skipped'}
            {ask.answeredAt === null ? '' : ` · ${formatClock(ask.answeredAt)}`}
          </span>
        )}
      </div>
      {open ? (
        <div>
          {step.note === null ? null : (
            <div className="wf-node-sub">
              <Spans spans={codeSpans(step.note)} />
            </div>
          )}
          <div className="wf-ask-actions">
            <button
              type="button"
              className="pd-btn pd-btn-secondary"
              disabled={!waiting}
              onClick={() => onAnswer(false)}
            >
              {ask?.skip ?? 'Skip'}
            </button>
            <button type="button" className="pd-btn pd-btn-primary" disabled={!waiting} onClick={() => onAnswer(true)}>
              {ask?.approve ?? 'Approve'}
            </button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

const STEP_GLYPHS = {
  pending: 'queued',
  skipped: 'queued',
  running: 'working',
  'needs-you': 'needs-you',
  done: 'done',
  failed: 'failed',
} as const satisfies Record<StepStatus, ThreadStatus>

const ROW_GLYPHS = {
  queued: 'queued',
  running: 'working',
  'needs-you': 'needs-you',
  done: 'done',
  failed: 'failed',
} as const satisfies Record<RowStatus, ThreadStatus>

function StepGlyph({ status }: { readonly status: StepStatus }) {
  const label = status === 'pending' ? 'Pending' : status === 'skipped' ? 'Skipped' : null
  return <Glyph status={STEP_GLYPHS[status]} label={label} />
}

function RowGlyph({ status }: { readonly status: RowStatus }) {
  return <Glyph status={ROW_GLYPHS[status]} label={null} />
}

/** A status glyph that draws its check, or pops, when it changes while the page is open. */
function Glyph({ status, label }: { readonly status: ThreadStatus; readonly label: string | null }) {
  const changed = useChangedSinceMount(status)
  return label === null ? (
    <StatusIcon
      key={status}
      status={status}
      draw={changed}
      className={changed && status === 'needs-you' ? 'pd-pop' : null}
    />
  ) : (
    <span className="wf-glyph" role="img" aria-label={label}>
      <StatusIcon status={status} labelled={false} />
    </span>
  )
}

function lineState(status: StepStatus): 'pending' | 'live' | 'done' {
  if (status === 'pending') return 'pending'
  return status === 'running' || status === 'needs-you' ? 'live' : 'done'
}
