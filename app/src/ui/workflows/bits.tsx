import type { TriggerSource } from '@pier/protocol'
import { useEffect, useRef } from 'react'
import { type Badge, badgeClass, type Span } from '../../state/workflows.ts'
import { useChangedSinceMount } from '../presence.ts'

/** The kind icons of the Schedules board, which the DS Icons group does not have. */
const KIND_PATHS = {
  Cron: { label: 'Cron', d: 'M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2' },
  Git: {
    label: 'Git',
    d: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9',
  },
  Webhook: {
    label: 'Webhook',
    d: 'M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1',
  },
  File: { label: 'File watch', d: 'M6 3h8l4 4v14H6zM14 3v4h4M9 13h6M9 17h4' },
  Settled: {
    label: 'pi event',
    d: 'M12 10.5a1.5 1.5 0 1 0 0 3 1.5 1.5 0 0 0 0-3zM8.5 8.5a5 5 0 0 0 0 7M15.5 8.5a5 5 0 0 1 0 7M5.6 5.6a9 9 0 0 0 0 12.8M18.4 5.6a9 9 0 0 1 0 12.8',
  },
  Command: {
    label: 'Command',
    d: 'M5.5 4.5h13a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-13a1 1 0 0 1-1-1v-13a1 1 0 0 1 1-1zM14 8.5l-4 7',
  },
} as const satisfies Record<TriggerSource['_tag'], { readonly label: string; readonly d: string }>

export function KindIcon({ kind }: { readonly kind: TriggerSource['_tag'] }) {
  const { label, d } = KIND_PATHS[kind]
  return (
    <svg className="wf-trigger-icon" viewBox="0 0 24 24" role="img" aria-label={label}>
      <path d={d} />
    </svg>
  )
}

/** The DS switch. */
export function Switch({
  checked,
  label,
  labelledBy,
  onChange,
}: {
  readonly checked: boolean
  readonly label?: string
  readonly labelledBy?: string
  readonly onChange: (checked: boolean) => void
}) {
  return (
    <label className="pd-switch">
      <input
        type="checkbox"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        aria-labelledby={labelledBy}
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="pd-switch-track">
        <span className="pd-switch-thumb" />
      </span>
    </label>
  )
}

/** A line of text and code, as the boards set paths and branch names. */
export function Spans({ spans }: { readonly spans: readonly Span[] }) {
  return spans.map((span, index) =>
    span.code ? (
      <span key={index} className="wf-code">
        {span.text}
      </span>
    ) : (
      span.text
    ),
  )
}

/** A badge that rises in when it changes while the page is open. */
export function StatusBadge({ badge }: { readonly badge: Badge }) {
  const changed = useChangedSinceMount(badge.label)
  return (
    <span key={badge.label} className={changed ? `${badgeClass(badge.tone)} pd-up` : badgeClass(badge.tone)}>
      {badge.label}
    </span>
  )
}

/** Calls `onEscape` on Escape while `active`, unless something open on the page, such as a menu, took the key. */
export function useEscape(active: boolean, onEscape: () => void) {
  const latest = useRef(onEscape)
  latest.current = onEscape
  useEffect(() => {
    if (!active) return
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === 'Escape' && !event.defaultPrevented) latest.current()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [active])
}
