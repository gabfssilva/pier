import { useAtomValue } from '@effect/atom-react'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { clockAtom, modelSettingsAtom } from '../../state/atoms.ts'
import { formatDuration } from '../../state/format.ts'
import {
  type CodeLine,
  codeLines,
  compactedMeta,
  editedFiles,
  opensByItself,
  type RetryStep,
  reasoningCalls,
  reasoningSummary,
  retryLabel,
  type StepState,
  scriptNote,
  scriptRows,
  scriptSummary,
  stepLabel,
  stepState,
  type ToolStep,
  totalDuration,
  type WorkStep,
} from '../../state/timeline.ts'
import { Chevron, Icon, Knot, type KnotKind } from '../glyphs.tsx'
import '../threads.css'

type WorkLineProps = {
  readonly steps: readonly WorkStep[]
  readonly live: boolean
  readonly turnWorking: boolean
  readonly isNew: (id: string) => boolean
  readonly onRestore: (checkpointId: string) => void
}

/**
 * A run of pi's work folded under one Reasoning line. It is open while the run works, and folds itself once the run
 * ends, unless the user opened or folded it.
 */
export function Reasoning(props: WorkLineProps) {
  const [choice, setChoice] = useState<boolean | null>(null)
  const open = choice ?? props.live
  return (
    <div className={props.live ? 'pd-reasoning pd-reasoning-live' : 'pd-reasoning'}>
      <button type="button" className="pd-work" aria-expanded={open} onClick={() => setChoice(!open)}>
        <Icon name="thinking" />
        <span className="pd-step-label">{props.live ? <span className="pd-shim">Reasoning</span> : 'Reasoning'}</span>
        <Chevron className="pd-chevron" />
        <span className="pd-step-meta">
          <ReasoningMeta steps={props.steps} />
        </span>
      </button>
      <div className="pd-fold">
        <div>
          <WorkLine {...props} />
        </div>
      </div>
    </div>
  )
}

function ReasoningMeta({ steps }: { readonly steps: readonly WorkStep[] }) {
  const counting = reasoningCalls(steps).some((call) => call.status === 'running' && call.durationMs === null)
  return counting ? <LiveReasoningMeta steps={steps} /> : <span>{reasoningSummary(steps, null)}</span>
}

function LiveReasoningMeta({ steps }: { readonly steps: readonly WorkStep[] }) {
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(clockAtom)))
  return <span>{reasoningSummary(steps, now)}</span>
}

/**
 * pi's work before its reply as a trail: a 32px line per step on a rail through a 16px node, what the step did folded
 * under its line. While the run works the trail is blue; when it ends it settles to grey.
 */
export function WorkLine({ steps, live, turnWorking, isNew, onRestore }: WorkLineProps) {
  return (
    <ol className={live ? 'pd-timeline pd-timeline-live' : 'pd-timeline'} aria-label="Work">
      {steps.map((step) => (
        <Step
          key={step.id}
          step={step}
          state={stepState(step, turnWorking)}
          enter={isNew(step.id)}
          onRestore={onRestore}
        />
      ))}
    </ol>
  )
}

function Step({
  step,
  state,
  enter,
  onRestore,
}: {
  readonly step: WorkStep
  readonly state: StepState
  readonly enter: boolean
  readonly onRestore: (checkpointId: string) => void
}) {
  const draw = useJustEnded(state)
  const className = enter ? 'pd-step pd-up' : 'pd-step'
  const knot: KnotKind = state === 'done' ? 'done' : state
  switch (step._tag) {
    case 'Checkpoint':
      return (
        <li className={className}>
          <div className="pd-work">
            <Knot kind="checkpoint" />
            <span className="pd-step-label">{stepLabel(step, state)}</span>
            <span className="pd-step-meta">
              <button type="button" className="pd-btn pd-btn-sm" onClick={() => onRestore(step.step.id)}>
                Restore
              </button>
            </span>
          </div>
        </li>
      )
    case 'Compacted':
      return (
        <li className={className}>
          <div className="pd-work">
            <Knot kind="done" />
            <span className="pd-step-label">{stepLabel(step, state)}</span>
            <span className="pd-step-meta">
              <span>{compactedMeta(step.step)}</span>
            </span>
          </div>
        </li>
      )
    case 'Thought':
      if (state === 'working') {
        return (
          <li className={className}>
            <div className="pd-work">
              <Knot kind="working" />
              <span className="pd-step-label">
                <span className="pd-shim">Thinking</span>
              </span>
            </div>
          </li>
        )
      }
      return (
        <Foldable
          className={className}
          knot={<Knot kind={knot} draw={draw} />}
          label={stepLabel(step, state)}
          meta={step.step.durationMs === null ? null : <span>{formatDuration(step.step.durationMs)}</span>}
          opensByItself={false}
          branch={false}
        >
          <p className="pd-thought">{step.step.text}</p>
        </Foldable>
      )
    case 'Tools':
      return (
        <Foldable
          className={className}
          knot={<Knot kind={knot} draw={draw} />}
          label={live(stepLabel(step, state), state)}
          meta={<Time calls={step.calls} />}
          opensByItself={opensByItself(step, state)}
          branch
        >
          <ol className="pd-calls">
            {step.calls.map((call) => (
              <Call key={call.id} call={call} />
            ))}
          </ol>
        </Foldable>
      )
    case 'Edits': {
      const files = editedFiles(step.calls)
      return (
        <Foldable
          className={className}
          knot={<Knot kind={knot} draw={draw} />}
          label={live(stepLabel(step, state), state)}
          meta={
            <>
              <span className="pd-add">+{files.reduce((sum, file) => sum + file.added, 0)}</span>
              <span className="pd-del">−{files.reduce((sum, file) => sum + file.removed, 0)}</span>
              <Time calls={step.calls} />
            </>
          }
          opensByItself={false}
          branch
        >
          <ol className="pd-calls">
            {files.map((file) => (
              <li key={file.path} className="pd-call">
                <span className="pd-call-arg">{file.path}</span>
                <span className="pd-add">+{file.added}</span>
                <span className="pd-del">−{file.removed}</span>
              </li>
            ))}
          </ol>
        </Foldable>
      )
    }
    case 'Codemode':
      return (
        <Foldable
          className={className}
          knot={<Knot kind={knot} draw={draw} />}
          label={
            <span className="pier-script-label">
              <code className="pd-tool-name">codemode</code>
              <span className="pd-muted">{live(scriptSummary(step.call), state)}</span>
            </span>
          }
          meta={<Time calls={[step.call]} />}
          opensByItself={opensByItself(step, state)}
          branch={false}
        >
          <ScriptCard call={step.call} />
        </Foldable>
      )
    case 'Retry':
      return <RetryRow className={className} step={step.step} />
  }
}

/**
 * A codemode script: its code, rising in line by line while pi writes it, a cell per tool call that fills as the call
 * runs and ends, and what it returned to the model.
 */
function ScriptCard({ call }: { readonly call: ToolStep }) {
  const script = call.script
  const note = scriptNote(call)
  return (
    <div className="pd-card pier-script">
      <ScriptCode code={script?.code ?? call.summary} writing={script?.writing ?? false} />
      {(script === null ? [] : scriptRows(script)).map((row) => (
        <div key={row.name} className="pier-script-row">
          <span className="pd-mono">tools.{row.name}</span>
          <span
            className="pier-script-cells"
            role="img"
            aria-label={`${row.done} of ${row.total} ${row.name} calls done`}
          >
            {row.cells.map((cell) => (
              <span key={cell.id} className={`pier-cell pier-cell-${cell.status}`} />
            ))}
          </span>
          <span className="pd-spacer" />
          <span className="pier-tabular">
            {row.done}/{row.total}
          </span>
        </div>
      ))}
      <div className="pier-script-note">{note === null ? null : <span className="pd-up">{note}</span>}</div>
    </div>
  )
}

function ScriptCode({ code, writing }: { readonly code: string; readonly writing: boolean }) {
  const box = useRef<HTMLDivElement>(null)
  const lines = codeLines(code)
  // Lines already written when the card appeared stay still; the ones pi writes after that rise in.
  const shown = useRef(writing ? 0 : lines.length)
  const from = shown.current
  useEffect(() => {
    shown.current = Math.max(shown.current, lines.length)
    const element = box.current
    if (writing && element !== null) element.scrollTop = element.scrollHeight
  })
  return (
    <div ref={box} className="pd-code pier-script-code">
      {lines.map((line) => (
        <div key={line.number} className={line.number > from ? 'pd-up' : undefined}>
          <Line line={line} />
        </div>
      ))}
    </div>
  )
}

function Line({ line }: { readonly line: CodeLine }) {
  if (line.folded === null) return <>{line.text === '' ? ' ' : line.text}</>
  return (
    <>
      {line.text} <span className="pier-fold-pill">{line.folded} lines</span> {line.close}
    </>
  )
}

/** pi retrying a failed response: a ring that empties until the attempt, then the attempt, then how it ended. */
function RetryRow({ className, step }: { readonly className: string; readonly step: RetryStep }) {
  const settings = Option.getOrNull(AsyncResult.value(useAtomValue(modelSettingsAtom)))
  const provider = settings?.providers.find((candidate) => candidate.id === step.provider)?.name ?? step.provider
  return (
    <li className={className}>
      <div className="pd-work">
        {step.state === 'waiting' ? (
          <RetryWait step={step} provider={provider} />
        ) : (
          <>
            <Knot kind={step.state === 'answered' ? 'done' : 'failed'} draw={step.state === 'answered'} />
            <span className="pd-step-label">{retryLabel(step, provider, step.at)}</span>
          </>
        )}
      </div>
    </li>
  )
}

function RetryWait({ step, provider }: { readonly step: RetryStep; readonly provider: string }) {
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(clockAtom))) ?? Date.now()
  // The ring spans the wait as this row first saw it.
  const [span] = useState(() => ({ at: step.at, total: Math.max(1, step.at - Date.now()) }))
  const total = span.at === step.at ? span.total : Math.max(1, step.at - now)
  const left = Math.max(0, step.at - now)
  return left === 0 ? (
    <>
      <Knot kind="working" />
      <span className="pd-step-label">{retryLabel(step, provider, now)}</span>
    </>
  ) : (
    <>
      <svg className="pd-knot pier-countdown" viewBox="0 0 16 16" role="img" aria-label="Waiting">
        <circle cx="8" cy="8" r="6" />
        <circle cx="8" cy="8" r="6" pathLength="1" strokeDasharray="1" strokeDashoffset={1 - left / total} />
      </svg>
      <span className="pd-step-label pier-tabular">{retryLabel(step, provider, now)}</span>
    </>
  )
}

/** A step with something under its line. It follows `opensByItself` until the user opens or folds it. */
function Foldable({
  className,
  knot,
  label,
  meta,
  opensByItself,
  branch,
  children,
}: {
  readonly className: string
  readonly knot: ReactNode
  readonly label: ReactNode
  readonly meta: ReactNode
  readonly opensByItself: boolean
  readonly branch: boolean
  readonly children: ReactNode
}) {
  const [choice, setChoice] = useState<boolean | null>(null)
  const open = choice ?? opensByItself
  return (
    <li className={className}>
      <button type="button" className="pd-work" aria-expanded={open} onClick={() => setChoice(!open)}>
        {knot}
        <span className="pd-step-label">{label}</span>
        <Chevron className="pd-chevron" />
        <span className="pd-step-meta">{meta}</span>
      </button>
      <div className="pd-fold">
        <div>
          <div className={branch ? 'pd-step-detail pd-step-branch' : 'pd-step-detail'}>{children}</div>
        </div>
      </div>
    </li>
  )
}

function Call({ call }: { readonly call: ToolStep }) {
  return (
    <li className="pd-call" aria-current={call.status === 'running' ? 'step' : undefined}>
      <span className="pd-call-name">{call.name}</span>
      <span className="pd-call-arg">{call.summary}</span>
      {call.status === 'failed' ? <span className="pd-del">Failed</span> : null}
      <Time calls={[call]} />
    </li>
  )
}

/** The time a step or a call took; it counts up while one of its calls runs. */
function Time({ calls }: { readonly calls: readonly ToolStep[] }) {
  return calls.some((call) => call.status === 'running' && call.durationMs === null) ? (
    <LiveTime calls={calls} />
  ) : (
    <Duration value={totalDuration(calls, null)} />
  )
}

function LiveTime({ calls }: { readonly calls: readonly ToolStep[] }) {
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(clockAtom)))
  return <Duration value={totalDuration(calls, now)} />
}

function Duration({ value }: { readonly value: string | null }) {
  return value === null ? null : <span>{value}</span>
}

/** A live label shimmers in `working` until its step ends. */
function live(label: string, state: StepState): ReactNode {
  return state === 'working' ? <span className="pd-shim">{label}</span> : label
}

/** True for the render where a step goes from working to done, so its check draws itself once. */
function useJustEnded(state: StepState): boolean {
  const previous = useRef(state)
  const ended = previous.current === 'working' && state === 'done'
  useEffect(() => {
    previous.current = state
  })
  return ended
}
