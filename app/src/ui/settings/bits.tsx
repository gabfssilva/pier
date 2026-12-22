import { StatusIcon } from '../glyphs.tsx'

/** A command at work: the 14px spinner and its word shimmering, as the board's Installing. */
export function Busy({ label }: { readonly label: string }) {
  return (
    <span className="pier-busy">
      <StatusIcon status="working" labelled={false} className="pier-step" />
      <span className="pd-shim">{label}</span>
    </span>
  )
}

/** A switch from the DS, labelled for screen readers by what it turns on. */
export function Switch({
  label,
  checked,
  disabled = false,
  onChange,
}: {
  readonly label: string
  readonly checked: boolean
  readonly disabled?: boolean
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <label className="pd-switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="pd-switch-track">
        <span className="pd-switch-thumb" />
      </span>
    </label>
  )
}

/** A source the user typed, offered as one action above the list: install it, or add it as a marketplace. */
export function SourceAction({
  verb,
  source,
  busy,
  onRun,
}: {
  readonly verb: string
  readonly source: string
  readonly busy: string | null
  readonly onRun: () => void
}) {
  return (
    <div className="pd-card pier-source pd-up">
      <span className="pier-source-text">
        {verb} <span className="pier-code">{source}</span>
      </span>
      {busy === null ? (
        <button type="button" className="pd-btn pd-btn-primary" onClick={onRun}>
          {verb}
        </button>
      ) : (
        <Busy label={busy} />
      )}
    </div>
  )
}
