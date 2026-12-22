import { useAtomValue } from '@effect/atom-react'
import { isNewer, type ThreadRef, type UpdateRun, type Updates } from '@pier/protocol'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useEffect, useState } from 'react'
import { describeFailure } from '../../state/errors.ts'
import { useReportedCommand } from '../../state/inbox.ts'
import { formatTook, type StepRow, stepRows, updatesAtom, updatesCommand } from '../../state/updates.ts'
import { Chevron, StatusIcon } from '../../ui/glyphs.tsx'
import { Failure } from '../../ui/Shell.tsx'
import { Switch } from '../../ui/settings/bits.tsx'
import '../../ui/updates.css'

export default function UpdatesScreen() {
  const result = useAtomValue(updatesAtom)
  return AsyncResult.match(result, {
    onInitial: () => <div className="pier-notice">Loading…</div>,
    onFailure: ({ cause }) => <div className="pier-notice">{describeFailure(cause)}</div>,
    onSuccess: ({ value }) => <UpdatesPage updates={value} />,
  })
}

function UpdatesPage({ updates }: { readonly updates: Updates }) {
  const see = useReportedCommand(updatesCommand.see)
  const updatePi = useReportedCommand(updatesCommand.updatePi)
  const updatePier = useReportedCommand(updatesCommand.updatePier)
  const setOptions = useReportedCommand(updatesCommand.setOptions)
  const { pi, pier, options } = updates
  const noticed = updates.notice !== null

  // Seeing this page is what the sidebar card asks for, so the card goes once the page shows.
  useEffect(() => {
    if (noticed) void see({ payload: undefined })
  }, [noticed, see])

  return (
    <>
      <header className="pier-page-head">
        <h1 className="pier-page-title">Updates</h1>
      </header>
      <Failure className="pier-new-error" />
      <div className="pier-updates">
        <ProductCard
          id="updates-pi"
          name="pi"
          version={pi.version}
          latest={pi.latest}
          run={pi.run}
          blocked={pi.blocked}
          onUpdate={() => void updatePi({ payload: undefined })}
          outcome={(run) => (
            <>
              <Line>New threads start on {run.to}</Line>
              {pi.finishing.length > 0 ? (
                <Line meta={titles(pi.finishing)}>
                  {pi.finishing.length === 1
                    ? '1 running thread finishes'
                    : `${pi.finishing.length} running threads finish`}{' '}
                  on {run.from}
                </Line>
              ) : null}
              {pi.fallback !== null ? (
                <Line meta={<span className="pd-mono">{pi.fallback.target}</span>}>Fallback {pi.fallback.version}</Line>
              ) : null}
            </>
          )}
        />
        <div className="pd-card">
          <Option
            label="Also update packages"
            checked={options.packages}
            onChange={(packages) => void setOptions({ payload: { options: { ...options, packages } } })}
          />
          <Option
            label="Also update the model catalog"
            checked={options.catalog}
            onChange={(catalog) => void setOptions({ payload: { options: { ...options, catalog } } })}
          />
        </div>
      </div>
      <ProductCard
        id="updates-pier"
        name="pier"
        version={pier.version}
        latest={pier.latest}
        run={pier.run}
        blocked={pier.blocked}
        onUpdate={() => void updatePier({ payload: undefined })}
        outcome={(run) => <Line>Restarts on {run.to} when idle</Line>}
      />
    </>
  )
}

/** pi or pier: its version, and its update while one runs, as a trail that folds into what changed. */
function ProductCard({
  id,
  name,
  version,
  latest,
  run,
  blocked,
  onUpdate,
  outcome,
}: {
  readonly id: string
  readonly name: string
  readonly version: string
  readonly latest: string | null
  readonly run: UpdateRun | null
  readonly blocked: string | null
  readonly onUpdate: () => void
  readonly outcome: (run: UpdateRun) => ReactNode
}) {
  const state = run?.outcome._tag ?? null
  const moving = run !== null && (state === 'Running' || state === 'Installed')
  const available = blocked === null && latest !== null && isNewer(latest, version)
  return (
    <section className="pd-card" aria-labelledby={id}>
      <div className="pier-update-head">
        <h2 id={id} className="pier-update-title">
          {name} {moving ? run.to : version}
        </h2>
        {moving && run.from !== run.to ? <span className="pd-tertiary pd-num">from {run.from}</span> : null}
        <span className="pd-spacer" />
        {state === 'Running' ? <span className="pd-badge pd-badge-working">Updating</span> : null}
        {state === 'Installed' ? <span className="pd-badge pd-badge-done pd-pop">Installed</span> : null}
        {!moving && available ? (
          <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm" onClick={onUpdate}>
            {state === 'Failed' ? 'Try again' : `Update to ${latest}`}
          </button>
        ) : null}
        {!moving && !available && blocked === null && latest !== null ? (
          <span className="pd-tertiary">Up to date</span>
        ) : null}
      </div>
      {run === null ? null : run.outcome._tag === 'Installed' ? (
        <Folded took={run.outcome.took} rows={stepRows(run)}>
          {outcome(run)}
        </Folded>
      ) : (
        <div className="pier-update-body">
          <Trail rows={stepRows(run)} />
          {run.outcome._tag === 'Failed' ? <p className="pier-update-failure">{run.outcome.message}</p> : null}
        </div>
      )}
      {run === null && blocked !== null ? <p className="pier-update-blocked">{blocked}</p> : null}
    </section>
  )
}

function Trail({ rows }: { readonly rows: readonly StepRow[] }) {
  return (
    <ol className="pier-update-trail" aria-label="Update steps">
      {rows.map((row, index) => (
        <li key={row.key} className="pier-update-step">
          {index < rows.length - 1 ? <span className="pier-update-rail" aria-hidden="true" /> : null}
          <StatusIcon status={STEP_STATUS[row.state]} draw={row.state === 'done'} />
          <span className={`pier-update-label${LABEL_CLASS[row.state]}`}>
            {row.label}
            {row.target === null ? null : <span className="pd-mono">{row.target}</span>}
          </span>
          <span className="pier-update-meta">{row.meta}</span>
        </li>
      ))}
    </ol>
  )
}

const STEP_STATUS = { queued: 'queued', live: 'working', done: 'done', failed: 'failed' } as const
const LABEL_CLASS = { queued: ' pd-tertiary', live: ' pd-shim', done: '', failed: '' } as const

/** A finished update: one line for its steps, which opens back into the trail, and what the update changed. */
function Folded({
  took,
  rows,
  children,
}: {
  readonly took: number
  readonly rows: readonly StepRow[]
  readonly children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <div className="pier-update-body pd-up">
      <button type="button" className="pier-update-summary" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StatusIcon status="done" />
        <span className="pd-spacer">Downloaded, verified and installed</span>
        <span className="pd-small pd-num">{formatTook(took)}</span>
        <Chevron className="pd-caret" />
      </button>
      {open ? <Trail rows={rows} /> : children}
    </div>
  )
}

function Line({ meta = null, children }: { readonly meta?: ReactNode; readonly children: ReactNode }) {
  return (
    <div className="pier-update-line">
      <span className="pd-spacer">{children}</span>
      {meta === null ? null : <span className="pier-update-meta">{meta}</span>}
    </div>
  )
}

function Option({
  label,
  checked,
  onChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <div className="pier-update-option">
      <span className="pd-spacer">{label}</span>
      <Switch label={label} checked={checked} onChange={onChange} />
    </div>
  )
}

function titles(threads: readonly ThreadRef[]): string {
  return threads.map((thread) => thread.title).join(', ')
}
