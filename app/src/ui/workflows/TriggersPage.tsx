import '../workflows.css'
import { useAtomValue } from '@effect/atom-react'
import type { MissedRuns, Trigger, TriggerRun } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useState } from 'react'
import { nowAtom } from '../../state/atoms.ts'
import { connection } from '../../state/connection.ts'
import { useReportedCommand } from '../../state/inbox.ts'
import {
  formatBudget,
  formatElapsed,
  formatLastRun,
  formatNextRun,
  formatRunAt,
  HISTORY_BADGES,
  triggerHref,
  workflowHref,
  workflowsBoardAtom,
  workflowsCommand,
} from '../../state/workflows.ts'
import { Square, StatusIcon } from '../glyphs.tsx'
import { AppLink, threadHref, useOpen } from '../links.tsx'
import { Present } from '../Present.tsx'
import { useChangedSinceMount } from '../presence.ts'
import { Segmented } from '../Segmented.tsx'
import { Failure } from '../Shell.tsx'
import { KindIcon, StatusBadge, Switch, useEscape } from './bits.tsx'
import { Create } from './Create.tsx'
import { Tabs } from './Tabs.tsx'

const LAST_RUNS = 10

const MISSED_OPTIONS = [
  { value: 'skip', label: 'Skip and show' },
  { value: 'wake', label: 'Run once on wake' },
] as const satisfies readonly { readonly value: MissedRuns; readonly label: string }[]

/** The Triggers tab: what starts prompts and workflows, and the details of the trigger picked. */
export function TriggersPage({ triggerId }: { readonly triggerId: string | null }) {
  const board = Option.getOrNull(AsyncResult.value(useAtomValue(workflowsBoardAtom)))
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(nowAtom))) ?? Date.now()
  const runTrigger = useReportedCommand(workflowsCommand.runTrigger)
  const setEnabled = useReportedCommand(workflowsCommand.setEnabled)
  const triggers = board?.triggers ?? []
  const selected = triggers.find((trigger) => trigger.id === triggerId) ?? triggers[0] ?? null
  const [creating, setCreating] = useState(false)
  // A triggers file that doesn't load leaves the list empty; its problems show in the list.
  const empty = board !== null && triggers.length === 0 && board.problems.length === 0
  const create = empty || creating
  const back = useChangedSinceMount(create)
  useEscape(creating && !empty, () => setCreating(false))

  const run = (trigger: Trigger) => void runTrigger({ payload: { triggerId: trigger.id } })
  const enable = (trigger: Trigger, enabled: boolean) =>
    void setEnabled({ payload: { triggerId: trigger.id, enabled } })

  return (
    <>
      <main className="pd-panel">
        <Tabs
          current="triggers"
          workflows={board?.workflows.length ?? null}
          triggers={board?.triggers.length ?? null}
          creating={board === null || empty ? null : creating}
          onCreating={setCreating}
        />
        {create ? (
          <Create guide="trigger" />
        ) : (
          <section className={back ? 'wf-triggers pd-fade' : 'wf-triggers'} aria-label="Triggers">
            <Present items={triggers} keyOf={(trigger) => trigger.id}>
              {(trigger) => (
                <Row
                  trigger={trigger}
                  now={now}
                  current={trigger === selected}
                  onRun={() => run(trigger)}
                  onEnable={(enabled) => enable(trigger, enabled)}
                />
              )}
            </Present>
            <Present items={board?.problems ?? []} keyOf={(problem) => `${problem.file}:${problem.message}`}>
              {(problem) => (
                <p className="wf-problem">
                  <StatusIcon status="failed" />
                  <span>
                    <span className="wf-code">{problem.file}</span>: {problem.message}
                  </span>
                </p>
              )}
            </Present>
          </section>
        )}
        <Failure className="pier-error" />
      </main>
      {create || selected === null ? null : (
        <Aside trigger={selected} now={now} onRun={() => run(selected)} onEnable={(on) => enable(selected, on)} />
      )}
    </>
  )
}

function Row({
  trigger,
  now,
  current,
  onRun,
  onEnable,
}: {
  readonly trigger: Trigger
  readonly now: number
  readonly current: boolean
  readonly onRun: () => void
  readonly onEnable: (enabled: boolean) => void
}) {
  const latest = trigger.runs[0]
  const open = useOpen()
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: the name is the row's link for the keyboard; a click anywhere else on the row picks it too
    // biome-ignore lint/a11y/useKeyWithClickEvents: as above
    <div
      className="wf-trigger"
      aria-current={current}
      onClick={(event) => {
        if (!isControl(event.target)) open({ href: triggerHref(trigger.id), replace: true })
      }}
    >
      <KindIcon kind={trigger.source._tag} />
      <div className="wf-trigger-text">
        <div className="wf-l1">
          <AppLink className="wf-name" href={triggerHref(trigger.id)}>
            {trigger.name}
          </AppLink>
          <span className="wf-src">
            <SourceLine trigger={trigger} />
          </span>
        </div>
        <div className="wf-l2">
          <Dotted parts={detailParts(trigger)} />
        </div>
      </div>
      <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm wf-run-now" onClick={onRun}>
        Run now
      </button>
      <span className="wf-time">
        {!trigger.enabled ? 'Paused' : latest === undefined ? 'No runs' : formatLastRun(latest.at, now)}
      </span>
      <span className="wf-badge-slot">
        {latest === undefined ? null : <StatusBadge badge={HISTORY_BADGES[latest.status]} />}
      </span>
      <Switch checked={trigger.enabled} label={trigger.name} onChange={onEnable} />
    </div>
  )
}

/** What a trigger listens to, as its row and its details name it. */
function SourceLine({ trigger }: { readonly trigger: Trigger }) {
  const source = trigger.source
  switch (source._tag) {
    case 'Cron':
      return source.schedule
    case 'Git':
      return (
        <>
          Watching <span className="wf-src-code">{source.watching}</span>
        </>
      )
    case 'Webhook':
      return <span className="wf-src-code">POST {source.path.replace(/^\/hooks\/[^/]+\//, '/hooks/[secret]/')}</span>
    case 'File':
      return <span className="wf-src-code">{source.glob}</span>
    case 'Settled':
      return 'Thread settled'
    case 'Command':
      return <span className="wf-src-code">/{source.name}</span>
  }
}

/** The row's second line: what it starts, where, and what to know about its source. */
function detailParts(trigger: Trigger): readonly ReactNode[] {
  const action =
    trigger.action._tag === 'Prompt' ? (
      'Prompt'
    ) : (
      <AppLink className="wf-link" href={workflowHref(trigger.action.id, null)}>
        Workflow {trigger.action.name}
      </AppLink>
    )
  const workspace =
    trigger.workspace === null ? (
      "the thread's project"
    ) : (
      <>
        <Square color={trigger.workspace.color} />
        <span>{trigger.workspace.name}</span>
      </>
    )
  const note = sourceNote(trigger)
  return note === null ? [action, workspace] : [action, workspace, note]
}

function sourceNote(trigger: Trigger): ReactNode {
  const source = trigger.source
  const latest = trigger.runs[0]
  const working = latest !== undefined && (latest.status === 'running' || latest.status === 'needs-you')
  switch (source._tag) {
    case 'Cron':
      return <span className="wf-code">{source.expression}</span>
    case 'Webhook':
      return source.signed === null ? null : source.signed ? (
        <span className="wf-ok">
          <svg viewBox="0 0 16 16" aria-hidden="true">
            <path
              d="M3.5 8.5l3 3 6-7"
              fill="none"
              stroke="var(--done-icon)"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
          signature verified
        </span>
      ) : (
        'not signed'
      )
    case 'File':
      return source.changed !== null && (working || !trigger.loopGuard) ? (
        <span key={source.changed} className="pd-up">
          <span className="wf-code">{source.changed}</span> changed
        </span>
      ) : null
    case 'Git':
    case 'Settled':
    case 'Command':
      return null
  }
}

function Dotted({ parts }: { readonly parts: readonly ReactNode[] }) {
  return parts.map((part, index) => (
    <span key={index} className="wf-part">
      {index === 0 ? null : <span aria-hidden="true">·</span>}
      {part}
    </span>
  ))
}

function Aside({
  trigger,
  now,
  onRun,
  onEnable,
}: {
  readonly trigger: Trigger
  readonly now: number
  readonly onRun: () => void
  readonly onEnable: (enabled: boolean) => void
}) {
  const setMissedRuns = useReportedCommand(workflowsCommand.setMissedRuns)
  const setLoopGuard = useReportedCommand(workflowsCommand.setLoopGuard)
  const [copied, setCopied] = useState(false)
  const source = trigger.source
  const webhookUrl =
    source._tag === 'Webhook' && connection !== null ? `${connection.url.replace(/\/+$/, '')}${source.path}` : null

  return (
    <aside className="pd-panel wf-aside-trigger" aria-label="Trigger details">
      <header className="wf-aside-head">
        {trigger.workspace === null ? null : <Square color={trigger.workspace.color} />}
        <h2>{trigger.name}</h2>
      </header>
      <div key={trigger.id} className="wf-aside-body pd-fade">
        <div>
          <div className="pd-muted">
            {source._tag === 'Cron' ? (
              <>
                {source.schedule} · <span className="wf-src-code">{source.expression}</span>
              </>
            ) : (
              <SourceLine trigger={trigger} />
            )}
          </div>
          <div className="wf-actions">
            <button type="button" className="pd-btn pd-btn-primary" onClick={onRun}>
              Run now
            </button>
            <button type="button" className="pd-btn pd-btn-secondary" onClick={() => onEnable(!trigger.enabled)}>
              <span key={String(trigger.enabled)} className="pd-swap">
                {trigger.enabled ? 'Pause' : 'Resume'}
              </span>
            </button>
            {webhookUrl === null ? null : (
              <button
                type="button"
                className="pd-btn pd-btn-secondary"
                onClick={() => {
                  void navigator.clipboard.writeText(webhookUrl).then(() => setCopied(true))
                }}
              >
                <span key={String(copied)} className={copied ? 'pd-swap wf-copied' : undefined}>
                  {copied ? 'Copied' : 'Copy URL'}
                </span>
              </button>
            )}
          </div>
        </div>

        <dl className="wf-kvs">
          <div className="wf-kv wf-kv-top">
            <dt>Starts</dt>
            <dd>
              {trigger.action._tag === 'Prompt' ? (
                <>
                  Prompt
                  <div className="wf-kv-note">{trigger.action.text}</div>
                </>
              ) : (
                <>
                  Workflow
                  <div className="wf-kv-note">
                    <AppLink className="wf-link" href={workflowHref(trigger.action.id, null)}>
                      {trigger.action.name}
                    </AppLink>
                  </div>
                </>
              )}
            </dd>
          </div>
          <div className="wf-kv">
            <dt>Workspace</dt>
            <dd className="wf-kv-line">
              {trigger.workspace === null ? (
                "The thread's project"
              ) : (
                <>
                  <Square color={trigger.workspace.color} />
                  {trigger.workspace.name}
                </>
              )}
            </dd>
          </div>
          {source._tag === 'Cron' ? (
            <div className="wf-kv wf-kv-missed">
              <dt id="wf-missed-label">Missed runs</dt>
              <dd>
                <Segmented
                  label="Missed runs"
                  options={MISSED_OPTIONS}
                  value={trigger.missedRuns}
                  onChange={(policy) => void setMissedRuns({ payload: { triggerId: trigger.id, policy } })}
                />
              </dd>
            </div>
          ) : null}
          <div className="wf-kv">
            <dt>Budget</dt>
            <dd>{formatBudget(trigger.budget) ?? 'None'}</dd>
          </div>
          <div className="wf-kv">
            <dt id="wf-loop-label">Loop guard</dt>
            <dd>
              <Switch
                checked={trigger.loopGuard}
                labelledBy="wf-loop-label"
                onChange={(enabled) => void setLoopGuard({ payload: { triggerId: trigger.id, enabled } })}
              />
            </dd>
          </div>
        </dl>

        {trigger.nextRuns.length === 0 ? null : (
          <div>
            <div className="wf-section-label">
              <span>Next runs</span>
              <span>{trigger.timezone}</span>
            </div>
            <div className="pd-card pd-card-list wf-card">
              {trigger.nextRuns.map((at) => {
                const next = formatNextRun(at, now, trigger.timezone)
                return (
                  <div key={at} className="wf-card-row">
                    <span className="wf-run-when">
                      {next.day} <span className="wf-soft">{next.relative}</span>
                    </span>
                    <span className="wf-tabular">{next.time}</span>
                  </div>
                )
              })}
            </div>
          </div>
        )}

        {trigger.runs.length === 0 ? null : (
          <div>
            <div className="wf-section-label">
              <span>Last runs</span>
            </div>
            <div className="pd-card pd-card-list wf-card">
              <Present items={trigger.runs.slice(0, LAST_RUNS)} keyOf={(run) => run.id}>
                {(run) => <LastRun trigger={trigger} run={run} now={now} />}
              </Present>
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}

function LastRun({ trigger, run, now }: { readonly trigger: Trigger; readonly run: TriggerRun; readonly now: number }) {
  const took = run.startedAt === null || run.endedAt === null ? null : formatElapsed(run.endedAt - run.startedAt)
  const note = run.status === 'done' ? took : run.reason
  const content = (
    <>
      <span className="wf-run-when" title={note ?? undefined}>
        {formatRunAt(run.at, now)} {note === null ? null : <span className="wf-soft">{note}</span>}
      </span>
      <StatusBadge badge={HISTORY_BADGES[run.status]} />
    </>
  )
  const action = trigger.action
  const href =
    run.runId !== null && action._tag === 'Workflow'
      ? workflowHref(action.id, run.runId)
      : run.threadId !== null
        ? threadHref(run.threadId)
        : null
  return href === null ? (
    <div className="wf-card-row">{content}</div>
  ) : (
    <AppLink className="wf-card-row" href={href}>
      {content}
    </AppLink>
  )
}

function isControl(target: EventTarget): boolean {
  return target instanceof Element && target.closest('a, button, label, input') !== null
}
