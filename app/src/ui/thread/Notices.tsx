import type { ModelLoad, ThreadId, ThreadMeta, Widget } from '@pier/protocol'
import { Option } from 'effect'
import { type ReactNode, useEffect, useState } from 'react'
import { command } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import type { TurnFailure } from '../../state/failures.ts'
import { formatDuration, formatTime } from '../../state/format.ts'
import { StatusIcon } from '../glyphs.tsx'
import { usePresence } from '../presence.ts'
import '../threads.css'

/** What a notice's action is doing: waiting to be pressed, running, or done for a moment before the notice goes. */
type Phase = 'idle' | 'busy' | 'ok'

/** A line that says what went wrong and what can be done about it; in the composer's tray it sits on the tray. */
export function NoticeLine({
  tray = false,
  icon,
  children,
  actions = null,
}: {
  readonly tray?: boolean
  readonly icon: ReactNode
  readonly children: ReactNode
  readonly actions?: ReactNode
}) {
  return (
    <div className={tray ? 'pier-notice-line pier-notice-tray pd-up' : 'pier-notice-line pd-up'} role="status">
      {icon}
      <span className="pier-grow">{children}</span>
      {actions}
    </div>
  )
}

export function FailedIcon() {
  return <StatusIcon status="failed" className="pier-ic-14" labelled />
}

export function DoneIcon() {
  return <StatusIcon status="done" className="pier-ic-14" draw labelled />
}

export function Spinner({ small = false }: { readonly small?: boolean }) {
  return <StatusIcon status="working" className={small ? 'pier-ic-12' : 'pier-ic-14'} labelled={!small} />
}

/** A button whose label turns into a spinner and `busyLabel` while its action runs. */
export function ActionButton({
  label,
  busyLabel,
  busy,
  kind = 'secondary',
  small = true,
  onClick,
}: {
  readonly label: string
  readonly busyLabel: string
  readonly busy: boolean
  readonly kind?: 'primary' | 'secondary' | 'ghost'
  readonly small?: boolean
  readonly onClick: () => void
}) {
  const classes = ['pd-btn', 'pier-press', small ? 'pd-btn-sm' : '', kind === 'ghost' ? '' : `pd-btn-${kind}`]
  return (
    <button type="button" className={classes.filter((name) => name !== '').join(' ')} disabled={busy} onClick={onClick}>
      {busy ? (
        <span className="pier-busy-label">
          {kind === 'primary' ? null : <Spinner small />}
          {busyLabel}
        </span>
      ) : (
        label
      )}
    </button>
  )
}

/** A done line that stays a few seconds and then leaves. */
export function OkLine({
  tray = false,
  children,
  at = null,
  onGone,
}: {
  readonly tray?: boolean
  readonly children: ReactNode
  readonly at?: number | null
  readonly onGone: () => void
}) {
  const [open, setOpen] = useState(true)
  const presence = usePresence(open)
  useEffect(() => {
    const timer = setTimeout(() => setOpen(false), OK_FOR_MS)
    return () => clearTimeout(timer)
  }, [])
  useEffect(() => {
    if (!presence.shown) onGone()
  })
  if (!presence.shown) return null
  return (
    <div
      className={`pier-notice-line${tray ? ' pier-notice-tray' : ''} ${presence.leaving ? 'pd-leave' : 'pd-up'}`}
      role="status"
      onAnimationEnd={presence.onAnimationEnd}
    >
      <DoneIcon />
      <span className="pier-grow">{children}</span>
      {at === null ? null : <span className="pd-tertiary pier-tabular">{formatTime(at)}</span>}
    </div>
  )
}

const OK_FOR_MS = 4000

/** How a failed or interrupted turn ends: what happened, and the way to carry on. */
export function TurnFailureView({ threadId, failure }: { readonly threadId: ThreadId; readonly failure: TurnFailure }) {
  switch (failure._tag) {
    case 'Exited':
      return <ExitedLine threadId={threadId} turn={failure.turn} log={failure.log} />
    case 'SignIn':
      return <SignInCard threadId={threadId} provider={failure.provider.id} name={failure.provider.name} />
    case 'Error':
      return <ErrorLine threadId={threadId} message={failure.message} />
    case 'Unreachable':
      // The composer's tray says it, where Retry and the fallback model are.
      return null
  }
}

function useRetry(threadId: ThreadId) {
  const retry = useCommand(command.retry)
  return (model: Parameters<typeof retry>[0]['payload']['model']) => retry({ payload: { threadId, model } })
}

function ExitedLine({
  threadId,
  turn,
  log,
}: {
  readonly threadId: ThreadId
  readonly turn: number
  readonly log: string
}) {
  const retry = useRetry(threadId)
  const [phase, setPhase] = useState<Phase>('idle')
  const [showLog, setShowLog] = useState(false)
  return (
    <div className="pier-notice-block">
      <NoticeLine
        icon={<FailedIcon />}
        actions={
          <>
            <ActionButton
              label="Resume"
              busyLabel="Resuming"
              busy={phase === 'busy'}
              onClick={async () => {
                setPhase('busy')
                setPhase(Option.isSome(await retry(null)) ? 'ok' : 'idle')
              }}
            />
            <button
              type="button"
              className="pd-btn pd-btn-sm"
              aria-expanded={showLog}
              onClick={() => setShowLog(!showLog)}
            >
              View log
            </button>
          </>
        }
      >
        pi exited during turn {turn}
      </NoticeLine>
      {showLog ? <pre className="pd-code pd-up">{log === '' ? 'No output' : log}</pre> : null}
    </div>
  )
}

/** Shown in place of the exit line once pi runs the turn again. */
export function ResumedLine({ turn, onGone }: { readonly turn: number; readonly onGone: () => void }) {
  return <OkLine onGone={onGone}>Resumed turn {turn}</OkLine>
}

function ErrorLine({ threadId, message }: { readonly threadId: ThreadId; readonly message: string }) {
  const retry = useRetry(threadId)
  const [busy, setBusy] = useState(false)
  return (
    <NoticeLine
      icon={<FailedIcon />}
      actions={
        <ActionButton
          label="Retry"
          busyLabel="Retrying"
          busy={busy}
          onClick={async () => {
            setBusy(true)
            await retry(null)
            setBusy(false)
          }}
        />
      }
    >
      <span className="pier-failed-text">{message}</span>
    </NoticeLine>
  )
}

/** A subscription whose sign-in expired: pi's own login runs in Terminal, and the card waits for it. */
function SignInCard({
  threadId,
  provider,
  name,
}: {
  readonly threadId: ThreadId
  readonly provider: string
  readonly name: string
}) {
  const signIn = useCommand(command.signIn)
  const retry = useRetry(threadId)
  const [phase, setPhase] = useState<Phase>('idle')
  const [at, setAt] = useState<number | null>(null)
  if (phase === 'ok') {
    return (
      <div className="pd-card pier-notice-card">
        <div className="pier-notice-line pd-up" role="status">
          <DoneIcon />
          <span className="pier-grow">Signed in to {name}</span>
          <span className="pd-tertiary pier-tabular">{at === null ? null : formatTime(at)}</span>
          <button type="button" className="pd-btn pd-btn-sm" onClick={() => void retry(null)}>
            Retry
          </button>
        </div>
      </div>
    )
  }
  return (
    <div className="pd-card pier-notice-card">
      <div className="pier-notice-row pd-up">
        <div className="pier-grow pier-notice-title">
          <span className="pd-badge pd-badge-needs">Needs you</span>
          <span className="pd-strong">{name} sign-in expired</span>
        </div>
        <ActionButton
          kind="primary"
          small={false}
          label="Sign in in terminal"
          busyLabel="Waiting for terminal"
          busy={phase === 'busy'}
          onClick={async () => {
            setPhase('busy')
            const signedIn = await signIn({ payload: { provider } })
            setAt(Option.getOrNull(signedIn))
            setPhase(Option.isSome(signedIn) ? 'ok' : 'idle')
          }}
        />
      </div>
    </div>
  )
}

/** A project with `.pi` resources nobody trusted yet: they load in this thread's next pi once it is trusted. */
export function TrustCard({ meta }: { readonly meta: ThreadMeta }) {
  const setTrust = useCommand(command.setTrust)
  const [phase, setPhase] = useState<Phase | 'dismissed' | 'gone'>('idle')
  const [at, setAt] = useState<number | null>(null)
  if (phase === 'dismissed' || phase === 'gone') return null
  if (phase === 'ok') {
    return (
      <div className="pd-card pier-notice-card">
        <OkLine at={at} onGone={() => setPhase('gone')}>
          Trusted {meta.projectName}
        </OkLine>
      </div>
    )
  }
  if (meta.trust !== 'ask') return null
  return (
    <div className="pd-card pier-notice-card pd-up">
      <div className="pier-notice-row">
        <div className="pier-grow pier-notice-title">
          <span className="pd-badge pd-badge-needs">Needs you</span>
          <span className="pd-strong">Trust {meta.projectName}?</span>
        </div>
        <button type="button" className="pd-btn pd-btn-secondary pier-press" onClick={() => setPhase('dismissed')}>
          Not now
        </button>
        <ActionButton
          kind="primary"
          small={false}
          label="Trust"
          busyLabel="Trusting"
          busy={phase === 'busy'}
          onClick={async () => {
            setPhase('busy')
            const done = await setTrust({ payload: { path: meta.project, trusted: true } })
            setAt(Date.now())
            setPhase(Option.isSome(done) ? 'ok' : 'idle')
          }}
        />
      </div>
    </div>
  )
}

/** Lines an extension drew for a terminal, which pier can only show as text; the terminal has the real thing. */
export function WidgetNotes({
  threadId,
  widgets,
}: {
  readonly threadId: ThreadId
  readonly widgets: readonly Widget[]
}) {
  const open = useCommand(command.openInTerminal)
  const [phase, setPhase] = useState<Phase>('idle')
  return (
    <>
      {widgets.map((widget) => (
        <div key={widget.key} className="pier-notice-block pd-up">
          <NoticeLine
            icon={<InfoIcon />}
            actions={
              phase === 'ok' ? (
                <span className="pier-busy-label pd-tertiary pd-up">
                  <StatusIcon status="done" className="pier-ic-12" draw />
                  Opened in terminal
                </span>
              ) : (
                <ActionButton
                  label="Open in terminal"
                  busyLabel="Opening"
                  busy={phase === 'busy'}
                  onClick={async () => {
                    setPhase('busy')
                    setPhase(Option.isSome(await open({ payload: { threadId } })) ? 'ok' : 'idle')
                  }}
                />
              )
            }
          >
            <span className="pd-mono pier-mono-12">{widget.key}</span>
          </NoticeLine>
          <pre className="pd-code">{widget.lines.join('\n')}</pre>
        </div>
      ))}
    </>
  )
}

function InfoIcon() {
  return (
    <svg className="pier-ic-14 pier-info" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 11v5M12 7.6v.1" />
    </svg>
  )
}

/**
 * A local model its server loads before it answers: the server's estimate fills the meter, and once loaded the line
 * says how long it took and leaves.
 */
export function ModelLoadLine({ load }: { readonly load: ModelLoad | null }) {
  const [gone, setGone] = useState<ModelLoad | null>(null)
  if (load === null || load === gone) return null
  if (load.loadedInMs !== null) {
    return (
      <OkLine onGone={() => setGone(load)}>
        <span className="pd-tertiary pier-tabular">
          Loaded {load.model} in {formatDuration(load.loadedInMs)}
        </span>
      </OkLine>
    )
  }
  return (
    <div className="pier-load pd-up">
      <NoticeLine icon={<Spinner />}>
        Loading {load.model}
        {load.percent === null ? null : <span className="pd-tertiary pier-tabular pier-load-pct">{load.percent}%</span>}
      </NoticeLine>
      {load.percent === null ? null : (
        <>
          <meter className="pd-sr" aria-label={`${load.model} loaded`} min={0} max={100} value={load.percent} />
          <span className="pier-meter" aria-hidden="true">
            <span style={{ width: `${load.percent}%` }} />
          </span>
        </>
      )}
    </div>
  )
}
