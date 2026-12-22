import '../workflows.css'
import { useAtomValue } from '@effect/atom-react'
import type { RunLine, Trigger, Workflow, WorkflowRun } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useState } from 'react'
import { clockAtom, nowAtom } from '../../state/atoms.ts'
import { formatCost } from '../../state/format.ts'
import { useReportedCommand } from '../../state/inbox.ts'
import {
  budgetUsed,
  formatBudget,
  formatRunDay,
  formatStarted,
  formatUsage,
  HISTORY_BADGES,
  RUN_BADGES,
  workflowHref,
  workflowRunAtom,
  workflowStarts,
  workflowsBoardAtom,
  workflowsCommand,
} from '../../state/workflows.ts'
import { Square, StatusIcon } from '../glyphs.tsx'
import { AppLink } from '../links.tsx'
import { Present } from '../Present.tsx'
import { useChangedSinceMount } from '../presence.ts'
import { Failure } from '../Shell.tsx'
import { Spans, StatusBadge, useEscape } from './bits.tsx'
import { Create } from './Create.tsx'
import { Flow } from './Flow.tsx'
import { Tabs } from './Tabs.tsx'

const RECENT_RUNS = 10

/** The Workflows tab: the workflow files, the flow of the run picked, and its details. */
export function WorkflowsPage({
  workflowId,
  runId,
}: {
  readonly workflowId: string | null
  readonly runId: string | null
}) {
  const board = Option.getOrNull(AsyncResult.value(useAtomValue(workflowsBoardAtom)))
  const workflows = board?.workflows ?? []
  const selected = workflows.find((workflow) => workflow.id === workflowId) ?? workflows[0] ?? null
  const line = selected === null ? null : (selected.runs.find((run) => run.id === runId) ?? selected.runs[0] ?? null)
  const [creating, setCreating] = useState(false)
  const empty = board !== null && workflows.length === 0
  const create = empty || creating
  const back = useChangedSinceMount(create)
  useEscape(creating && !empty, () => setCreating(false))

  return (
    <>
      <main className="pd-panel">
        <Tabs
          current="workflows"
          workflows={board?.workflows.length ?? null}
          triggers={board?.triggers.length ?? null}
          creating={board === null || empty ? null : creating}
          onCreating={setCreating}
        />
        {create ? (
          <Create guide="workflow" />
        ) : (
          <div className={back ? 'wf-body pd-fade' : 'wf-body'}>
            <section className="wf-list" aria-label="Workflow definitions">
              <Present items={workflows} keyOf={(workflow) => workflow.id}>
                {(workflow) => (
                  <WorkflowItem workflow={workflow} triggers={board?.triggers ?? []} current={workflow === selected} />
                )}
              </Present>
            </section>
            {selected === null ? (
              <section className="wf-canvas" aria-label="Run" />
            ) : line === null ? (
              <Canvas workflow={selected} run={null} triggers={board?.triggers ?? []} />
            ) : (
              <WatchedCanvas key={line.id} workflow={selected} line={line} triggers={board?.triggers ?? []} />
            )}
          </div>
        )}
        <Failure className="pier-error" />
      </main>
      {create || selected === null ? null : line === null ? (
        <Aside workflow={selected} run={null} />
      ) : (
        <WatchedAside key={line.id} workflow={selected} line={line} />
      )}
    </>
  )
}

function WorkflowItem({
  workflow,
  triggers,
  current,
}: {
  readonly workflow: Workflow
  readonly triggers: readonly Trigger[]
  readonly current: boolean
}) {
  const latest = workflow.runs[0]
  const starts = workflowStarts(workflow, triggers)
  return (
    <AppLink className="wf-item" href={workflowHref(workflow.id, null)} current={current}>
      <Square color={workflow.workspace.color} />
      <span className="wf-item-text">
        <span className="pd-strong">{workflow.name}</span>
        <span className="wf-item-meta">
          {workflow.error !== null
            ? "Can't load"
            : starts.map((span, index) => (
                <span key={index}>
                  {index === 0 ? null : ' · '}
                  <Spans spans={[span]} />
                </span>
              ))}
        </span>
      </span>
      {latest?.status === 'running' ? <StatusIcon status="working" /> : null}
      {latest?.status === 'needs-you' ? <StatusIcon status="needs-you" className="pd-pop" /> : null}
    </AppLink>
  )
}

type CanvasProps = { readonly workflow: Workflow; readonly triggers: readonly Trigger[] }

function WatchedCanvas({ workflow, line, triggers }: CanvasProps & { readonly line: RunLine }) {
  const state = AsyncResult.value(useAtomValue(workflowRunAtom(line.id)))
  const run = Option.match(state, {
    onNone: () => null,
    onSome: (value) => (value._tag === 'Ready' ? value.run : null),
  })
  return <Canvas workflow={workflow} run={run} triggers={triggers} />
}

function Canvas({ workflow, run, triggers }: CanvasProps & { readonly run: WorkflowRun | null }) {
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(clockAtom))) ?? Date.now()
  const answer = useReportedCommand(workflowsCommand.answerAsk)
  return (
    <section
      className="wf-canvas"
      aria-label={run === null ? `${workflow.name}, read only` : `Run ${run.number} of ${workflow.name}, read only`}
    >
      {workflow.error !== null && run === null ? (
        <p className="wf-notice wf-code pd-up">{workflow.error}</p>
      ) : (
        <Flow
          run={run}
          outline={workflow.outline}
          starts={workflowStarts(workflow, triggers)}
          now={now}
          answer={(step, approved) => {
            if (run !== null) void answer({ payload: { runId: run.id, step, approved } })
          }}
        />
      )}
    </section>
  )
}

function WatchedAside({ workflow, line }: { readonly workflow: Workflow; readonly line: RunLine }) {
  const state = AsyncResult.value(useAtomValue(workflowRunAtom(line.id)))
  const run = Option.match(state, {
    onNone: () => null,
    onSome: (value) => (value._tag === 'Ready' ? value.run : null),
  })
  return <Aside workflow={workflow} run={run} />
}

function Aside({ workflow, run }: { readonly workflow: Workflow; readonly run: WorkflowRun | null }) {
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(nowAtom))) ?? Date.now()
  const clock = Option.getOrNull(AsyncResult.value(useAtomValue(clockAtom))) ?? now
  const openSource = useReportedCommand(workflowsCommand.openSource)
  const budget = formatBudget(run?.budget ?? workflow.budget)
  const others = workflow.runs.filter((other) => other.id !== run?.id).slice(0, RECENT_RUNS)
  const used = run === null ? 0 : budgetUsed(run, clock)
  return (
    <aside className="pd-panel wf-aside-run" aria-label="Run details">
      <header className="wf-aside-head">
        <Square color={workflow.workspace.color} />
        <h2>{run === null ? workflow.name : `${workflow.name} #${run.number}`}</h2>
      </header>
      <div key={run?.id ?? workflow.id} className="wf-aside-body pd-fade">
        <dl className="wf-kvs">
          <div className="wf-kv">
            <dt>Status</dt>
            <dd>
              {run === null ? (
                <span className="pd-muted">{workflow.error === null ? 'Not run yet' : "Can't load"}</span>
              ) : (
                <StatusBadge badge={RUN_BADGES[run.status]} />
              )}
            </dd>
          </div>
          {run === null ? null : (
            <>
              <div className="wf-kv">
                <dt>Started</dt>
                <dd>
                  <span className="wf-tabular">{formatStarted(run.startedAt, now)}</span> by {run.origin.by}
                </dd>
              </div>
              <div className="wf-kv">
                <dt>Usage</dt>
                <dd>
                  <span className="wf-tabular">{formatUsage(run.usage.tokens)}</span> tokens ·{' '}
                  {formatCost(run.usage.cost)}
                </dd>
              </div>
            </>
          )}
          <div className="wf-kv wf-kv-top">
            <dt>Budget</dt>
            <dd className="wf-kv-stack">
              <span>{budget ?? 'None'}</span>
              {budget === null || run === null ? null : (
                // biome-ignore lint/a11y/useSemanticElements: a <meter> can't be drawn as the board's bar in every engine
                <span
                  className="wf-meter"
                  role="meter"
                  aria-label="Budget used"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={used}
                >
                  <span style={{ width: `${used}%` }} />
                </span>
              )}
            </dd>
          </div>
          {run?.error == null && workflow.error === null ? null : (
            <div className="wf-kv wf-kv-top">
              <dt>Error</dt>
              <dd className="wf-kv-note wf-kv-error" title={run?.error ?? workflow.error ?? undefined}>
                {run?.error ?? workflow.error}
              </dd>
            </div>
          )}
        </dl>

        <div>
          <div className="wf-section-label wf-source-label">
            <span>Source</span>
            <button
              type="button"
              className="pd-btn pd-btn-secondary pd-btn-sm"
              onClick={() => void openSource({ payload: { workflowId: workflow.id } })}
            >
              Open in editor
            </button>
          </div>
          <div className="wf-source">{workflow.source}</div>
        </div>

        {others.length === 0 ? null : (
          <div>
            <div className="wf-section-label">
              <span>Recent runs</span>
            </div>
            <div className="pd-card pd-card-list wf-card">
              <Present items={others} keyOf={(other) => other.id}>
                {(other) => (
                  <AppLink className="wf-card-row" href={workflowHref(workflow.id, other.id)}>
                    <span className="wf-run-number">#{other.number}</span>
                    <span className="wf-run-line">{other.line}</span>
                    <span className="wf-node-meta">{formatRunDay(other.startedAt, now)}</span>
                    <StatusBadge badge={HISTORY_BADGES[other.status]} />
                  </AppLink>
                )}
              </Present>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
