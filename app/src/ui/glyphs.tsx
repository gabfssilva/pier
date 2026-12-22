import type { ProjectColor, ThreadStatus } from '@pier/protocol'
import { createElement, type ReactNode } from 'react'
import { type IconDef, type IconName, icons } from '../design/icons.ts'

/** Glyphs the DS markup draws inline that have no file in the Icons group. */
const EXTRA = {
  'caret-down': { viewBox: '0 0 24 24', strokeWidth: 1.5, shapes: [{ tag: 'path', props: { d: 'M6 9l6 6 6-6' } }] },
  'caret-up': { viewBox: '0 0 24 24', strokeWidth: 1.5, shapes: [{ tag: 'path', props: { d: 'M6 15l6-6 6 6' } }] },
  arrow: { viewBox: '0 0 24 24', strokeWidth: 1.8, shapes: [{ tag: 'path', props: { d: 'M5 12h14M13 6l6 6-6 6' } }] },
  drop: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    shapes: [{ tag: 'path', props: { d: 'M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14' } }],
  },
  file: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.5,
    shapes: [
      {
        tag: 'path',
        props: { d: 'M6.5 3.5H14l4 4v12.5a.5.5 0 0 1-.5.5h-11A.5.5 0 0 1 6 20V4a.5.5 0 0 1 .5-.5zM14 3.5V8h4' },
      },
    ],
  },
  check: { viewBox: '0 0 16 16', strokeWidth: 1.6, shapes: [{ tag: 'path', props: { d: 'M3.5 8.5l3 3 6-7' } }] },
  branch: {
    viewBox: '0 0 24 24',
    strokeWidth: 1.6,
    shapes: [
      {
        tag: 'path',
        props: { d: 'M6 3v12M18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a9 9 0 0 1-9 9' },
      },
    ],
  },
} as const satisfies Record<string, IconDef>

export type GlyphName = IconName | keyof typeof EXTRA

const ALL: Record<GlyphName, IconDef> = { ...icons, ...EXTRA }

const SIZES = { md: 'pd-ic', sm: 'pd-ic pd-ic-sm', xs: 'pd-ic pd-ic-xs' } as const

/** A stroke icon from the DS Icons group, in `currentColor`. Decorative unless it gets a label. */
export function Icon({
  name,
  size = 'md',
  className,
  label,
}: {
  readonly name: GlyphName
  readonly size?: keyof typeof SIZES
  readonly className?: string
  readonly label?: string
}) {
  const icon = ALL[name]
  return (
    <svg
      className={className === undefined ? SIZES[size] : `${SIZES[size]} ${className}`}
      viewBox={icon.viewBox}
      role={label === undefined ? undefined : 'img'}
      aria-label={label}
      aria-hidden={label === undefined ? true : undefined}
      style={icon.strokeWidth === 1.5 ? undefined : { strokeWidth: icon.strokeWidth }}
    >
      {icon.shapes.map((shape, index) => createElement(shape.tag, { key: index, ...shape.props }))}
    </svg>
  )
}

/** The 12px chevron that turns when a step or a pill opens. */
export function Chevron({ className }: { readonly className?: string }) {
  return (
    <svg
      className={className === undefined ? 'pd-ic pd-ic-xs' : `pd-ic pd-ic-xs ${className}`}
      viewBox="0 0 12 12"
      aria-hidden="true"
    >
      <path d="M3.5 5.25 6 7.75l2.5-2.5" />
    </svg>
  )
}

export const STATUS_LABELS = {
  working: 'Working',
  'needs-you': 'Needs you',
  done: 'Done',
  failed: 'Failed',
  queued: 'Queued',
} as const satisfies Record<ThreadStatus, string>

/** The 14px run-state glyph. `labelled` gives it its own label when no word beside it says the state. */
export function StatusIcon({
  status,
  labelled = true,
  draw = false,
  className: extra = null,
}: {
  readonly status: ThreadStatus
  readonly labelled?: boolean
  readonly draw?: boolean
  /** A size other than the 16px of a status: notices use 14px, buttons 12px. */
  readonly className?: string | null
}) {
  const base = draw && status === 'done' ? `${STATUS_CLASSES[status]} pd-draw` : STATUS_CLASSES[status]
  const className = extra === null ? base : `${base} ${extra}`
  const shapes = statusShapes(status)
  return labelled ? (
    <svg className={className} viewBox="0 0 16 16" role="img" aria-label={STATUS_LABELS[status]}>
      {shapes}
    </svg>
  ) : (
    <svg className={className} viewBox="0 0 16 16" aria-hidden="true">
      {shapes}
    </svg>
  )
}

const STATUS_CLASSES = {
  working: 'pd-status pd-status-working',
  'needs-you': 'pd-status pd-status-needs',
  done: 'pd-status pd-status-done',
  failed: 'pd-status pd-status-failed',
  queued: 'pd-status pd-status-queued',
} as const satisfies Record<ThreadStatus, string>

function statusShapes(status: ThreadStatus): ReactNode {
  switch (status) {
    case 'working':
      return (
        <>
          <circle cx="8" cy="8" r="6" />
          <path d="M8 2a6 6 0 0 1 6 6" />
        </>
      )
    case 'needs-you':
      return (
        <>
          <circle cx="8" cy="8" r="6" />
          <path d="M8 4.5a3.5 3.5 0 0 1 0 7z" />
        </>
      )
    case 'done':
      return <path d="M3.5 8.5l3 3 6-7" pathLength="1" />
    case 'failed':
      return (
        <>
          <circle cx="8" cy="8" r="7" />
          <path d="M8 4.75v3.75" />
          <circle cx="8" cy="11.25" r="0.9" />
        </>
      )
    case 'queued':
      return <circle cx="8" cy="8" r="6" />
  }
}

export type KnotKind = 'done' | 'working' | 'needs' | 'failed' | 'checkpoint'

/** A 16px timeline node. A done knot draws its check once when `draw` is set, as a step that just ended. */
export function Knot({ kind, draw = false }: { readonly kind: KnotKind; readonly draw?: boolean }) {
  switch (kind) {
    case 'done':
      return (
        <svg
          className={draw ? 'pd-knot pd-knot-done pd-draw' : 'pd-knot pd-knot-done'}
          viewBox="0 0 16 16"
          role="img"
          aria-label="Done"
        >
          <circle cx="8" cy="8" r="8" />
          <path d="M5.25 8.25l1.85 1.85 3.65-4.1" pathLength="1" />
        </svg>
      )
    case 'working':
      return (
        <svg className="pd-knot pd-knot-working" viewBox="0 0 16 16" role="img" aria-label="Working">
          <circle cx="8" cy="8" r="7.25" />
          <path d="M8 .75A7.25 7.25 0 0 1 15.25 8" />
        </svg>
      )
    case 'needs':
      return (
        <svg className="pd-knot pd-knot-needs" viewBox="0 0 16 16" role="img" aria-label="Needs you">
          <circle cx="8" cy="8" r="7.25" pathLength="20" />
        </svg>
      )
    case 'failed':
      return (
        <svg className="pd-knot pd-knot-failed" viewBox="0 0 16 16" role="img" aria-label="Failed">
          <circle cx="8" cy="8" r="8" />
          <circle cx="8" cy="11.5" r="0.95" />
          <path d="M8 4.5v4" />
        </svg>
      )
    case 'checkpoint':
      return (
        <svg className="pd-knot pd-knot-checkpoint" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="8" />
          <path d="M6 11.5v-7h4.5l-1 1.75 1 1.75H6" />
        </svg>
      )
  }
}

export function Square({ color }: { readonly color: ProjectColor }) {
  return <span className={`pd-square pd-square-${color}`} aria-hidden="true" />
}

/** The 16px context ring; the percentage is in its tooltip. */
export function ContextRing({ percent }: { readonly percent: number | null }) {
  const value = Math.round(percent ?? 0)
  return (
    <span className="pd-context" role="img" aria-label={`Context ${value}% used`} title={`Context ${value}% used`}>
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle cx="8" cy="8" r="6" />
        <circle
          className="pier-context-fill"
          cx="8"
          cy="8"
          r="6"
          pathLength="100"
          strokeDasharray={`${value} 100`}
          transform="rotate(-90 8 8)"
        />
      </svg>
    </span>
  )
}
