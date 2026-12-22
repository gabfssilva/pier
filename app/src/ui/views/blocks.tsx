// The @pi/ui blocks. Plain React and CSS, with no host, router or atoms, so apps bundle the same components.
import type { Block, LeafBlock, UiStatus, View } from '@pier/protocol'
import { type ReactNode, useRef } from 'react'
import { StatusIcon } from '../glyphs.tsx'
import { Markdown } from '../thread/Markdown.tsx'
import '../views.css'

type Steps = Extract<LeafBlock, { readonly type: 'steps' }>
type Matrix = Extract<LeafBlock, { readonly type: 'matrix' }>
type Changes = Extract<LeafBlock, { readonly type: 'changes' }>
type Bars = Extract<LeafBlock, { readonly type: 'bars' }>
type List = Extract<LeafBlock, { readonly type: 'list' }>

/** Inline view without a title: each block is a card of its own, `columns` side by side. */
export function ViewCards({ view, enter }: { readonly view: View; readonly enter: boolean }) {
  const isNew = useArrivals(
    view.blocks.flatMap((block, index) => {
      const key = blockKey(block, index)
      return block.type === 'columns' ? [key, ...block.blocks.map((leaf, at) => `${key}/${blockKey(leaf, at)}`)] : [key]
    }),
  )
  return (
    <div className="pier-view-cards">
      {view.blocks.map((block, index) => {
        const key = blockKey(block, index)
        const rise = enter || isNew(key)
        return block.type === 'columns' ? (
          <div key={key} className="pier-view-columns">
            {block.blocks.map((leaf, at) => (
              <BlockCard key={blockKey(leaf, at)} block={leaf} rise={rise || isNew(`${key}/${blockKey(leaf, at)}`)} />
            ))}
          </div>
        ) : (
          <BlockCard key={key} block={block} rise={rise} />
        )
      })}
    </div>
  )
}

function BlockCard({ block, rise }: { readonly block: LeafBlock; readonly rise: boolean }) {
  const title = block.type === 'text' ? undefined : block.title
  const aside = asideOf(block)
  return (
    <section className={rise ? 'pd-card pier-view-card pd-up' : 'pd-card pier-view-card'} aria-label={title}>
      {title === undefined ? null : (
        <div className="pier-view-head">
          <span>{title}</span>
          {aside}
        </div>
      )}
      <BlockBody block={block} />
    </section>
  )
}

/** A titled view in the thread: a figure whose caption opens it in the Preview tab or saves it as an app. */
export function ViewFigure({
  view,
  enter,
  actions,
}: {
  readonly view: View
  readonly enter: boolean
  readonly actions: ReactNode
}) {
  return (
    <figure className={enter ? 'pd-card pier-view-figure pd-up' : 'pd-card pier-view-figure'}>
      <figcaption>
        <span className="pier-view-title">{view.title}</span>
        {view.subtitle === undefined ? null : <span className="pier-view-subtitle">{view.subtitle}</span>}
        <span className="pd-spacer" />
        {actions}
      </figcaption>
      <Sections blocks={view.blocks} labelled={view.blocks.length > 1} />
    </figure>
  )
}

/** The view in the Preview tab: one card with a section per block. */
export function ViewSections({ view }: { readonly view: View }) {
  return (
    <section className="pd-card pier-view-sections" aria-label={view.title}>
      {leaves(view.blocks).map((block, index) => {
        const title = block.type === 'text' ? undefined : block.title
        return (
          <section key={blockKey(block, index)} aria-label={title}>
            {title === undefined ? null : (
              <div className="pier-view-head">
                <span>{title}</span>
              </div>
            )}
            <BlockBody block={block} />
          </section>
        )
      })}
    </section>
  )
}

/** The view as an app's page shows it: its title, then its blocks at full size. */
export function ViewPage({ view }: { readonly view: View }) {
  return (
    <div className="pier-view-page">
      {view.title === undefined ? null : (
        <div className="pier-view-page-head">
          <span>{view.title}</span>
          {view.subtitle === undefined ? null : <span className="pd-small pd-tertiary">{view.subtitle}</span>}
        </div>
      )}
      <Sections blocks={view.blocks} labelled={view.blocks.length > 1} />
    </div>
  )
}

function Sections({ blocks, labelled }: { readonly blocks: readonly Block[]; readonly labelled: boolean }) {
  return leaves(blocks).map((block, index) => {
    const title = block.type === 'text' ? undefined : block.title
    return (
      <div key={blockKey(block, index)}>
        {labelled && title !== undefined ? <div className="pier-view-section-label">{title}</div> : null}
        <BlockBody block={block} />
      </div>
    )
  })
}

function leaves(blocks: readonly Block[]): readonly LeafBlock[] {
  return blocks.flatMap((block) => (block.type === 'columns' ? block.blocks : [block]))
}

/** What a card's header says beside the title: how many steps are done, or the lines the files changed. */
function asideOf(block: LeafBlock): ReactNode {
  switch (block.type) {
    case 'steps':
      return (
        <span className="pier-view-aside pd-tertiary">
          {block.items.filter((item) => item.status === 'done').length}/{block.items.length}
        </span>
      )
    case 'changes':
      return (
        <span className="pier-view-aside pier-view-delta">
          <Delta
            added={block.files.reduce((sum, file) => sum + file.added, 0)}
            removed={block.files.reduce((sum, file) => sum + file.removed, 0)}
          />
        </span>
      )
    default:
      return null
  }
}

export function BlockBody({ block }: { readonly block: LeafBlock }) {
  switch (block.type) {
    case 'steps':
      return <StepsBody block={block} />
    case 'matrix':
      return <MatrixBody block={block} />
    case 'changes':
      return <ChangesBody block={block} />
    case 'bars':
      return <BarsBody block={block} />
    case 'list':
      return <ListBody block={block} />
    case 'table':
      return (
        <table className="pier-view-table">
          <thead>
            <tr>
              {block.columns.map((column, index) => (
                <th key={keyAt(column, index)}>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {block.rows.map((row, index) => (
              <tr key={index}>
                {row.map((cell, at) => (
                  <td key={keyAt(cell, at)} title={cell}>
                    <Inline text={cell} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )
    case 'stats':
      return (
        <div className="pier-view-stats">
          {block.items.map((item, index) => (
            <div key={keyAt(item.label, index)} className="pier-view-stat">
              <span className="pd-small">{item.label}</span>
              <span className="pier-view-number">{item.value}</span>
              {item.note === undefined ? null : <span className="pd-small">{item.note}</span>}
            </div>
          ))}
        </div>
      )
    case 'text':
      return (
        <div className="pier-view-text">
          <Markdown text={block.text} />
        </div>
      )
  }
}

function StepsBody({ block }: { readonly block: Steps }) {
  const isNew = useArrivals(block.items.map((item, index) => keyAt(item.label, index)))
  return (
    <div className="pier-view-steps">
      {block.items.map((item, index) => {
        const key = keyAt(item.label, index)
        return (
          <div key={key} className={isNew(key) ? 'pier-view-row pd-up' : 'pier-view-row'} data-status={item.status}>
            <span className="pier-view-disc">
              <Status status={item.status} />
            </span>
            <span className="pier-view-label">
              <Inline text={item.label} />
            </span>
            {item.meta === undefined ? null : <span className="pier-view-meta">{item.meta}</span>}
          </div>
        )
      })}
    </div>
  )
}

function MatrixBody({ block }: { readonly block: Matrix }) {
  return (
    <div
      className="pier-view-matrix"
      style={{ gridTemplateColumns: `64px repeat(${Math.max(1, block.columns.length)}, minmax(0, 1fr))` }}
    >
      <span className="pier-view-corner">{block.corner ?? ''}</span>
      {block.columns.map((column, index) => (
        <span key={keyAt(column, index)} className="pier-view-colhead">
          {column}
        </span>
      ))}
      {block.rows.map((row, index) => (
        <MatrixRow key={keyAt(row.label, index)} row={row} columns={block.columns} />
      ))}
    </div>
  )
}

function MatrixRow({ row, columns }: { readonly row: Matrix['rows'][number]; readonly columns: readonly string[] }) {
  return (
    <>
      <span className="pier-view-rowhead">{row.label}</span>
      {columns.map((column, index) => {
        const status = row.cells[index] ?? 'queued'
        return (
          <span
            key={keyAt(column, index)}
            className="pier-view-cell"
            role="img"
            aria-label={`${row.label} ${column}: ${CELL_WORDS[status]}`}
          >
            <Status status={status} labelled={false} />
          </span>
        )
      })}
    </>
  )
}

const CELL_WORDS = {
  done: 'passed',
  working: 'running',
  'needs-you': 'needs you',
  failed: 'failed',
  queued: 'queued',
} as const satisfies Record<UiStatus, string>

function ChangesBody({ block }: { readonly block: Changes }) {
  const isNew = useArrivals(block.files.map((file) => file.path))
  return (
    <div>
      {block.files.map((file) => (
        <div key={file.path} className={isNew(file.path) ? 'pier-view-row pd-up' : 'pier-view-row'}>
          <span className="pier-view-path" title={file.path}>
            {file.path}
          </span>
          <span className="pier-view-delta">
            <Delta added={file.added} removed={file.removed} />
          </span>
        </div>
      ))}
    </div>
  )
}

function Delta({ added, removed }: { readonly added: number; readonly removed: number }) {
  return (
    <>
      <span className="pd-add">+{added}</span> <span className="pd-del">−{removed}</span>
    </>
  )
}

function BarsBody({ block }: { readonly block: Bars }) {
  const top = Math.max(0, ...block.items.map((item) => item.value))
  const first = block.items.findIndex((item) => item.value === top)
  return (
    <div className="pier-view-bars">
      {block.items.map((item, index) => (
        <div key={keyAt(item.label, index)} className="pier-view-bar" data-top={index === first ? '' : undefined}>
          <span className="pier-view-barlabel">{item.label}</span>
          <span className="pier-view-track">
            <span
              className="pier-view-fill"
              style={{
                width: `${top > 0 ? (Math.max(0, item.value) / top) * 100 : 0}%`,
                animationDelay: `${index * 90}ms`,
              }}
            />
          </span>
          <span className="pier-view-value">{item.display ?? String(item.value)}</span>
        </div>
      ))}
    </div>
  )
}

function ListBody({ block }: { readonly block: List }) {
  const isNew = useArrivals(block.items.map((item, index) => keyAt(item.label, index)))
  if (block.items.length === 0) return <div className="pier-view-empty pd-up">{block.empty ?? 'Nothing here'}</div>
  return (
    <div>
      {block.items.map((item, index) => {
        const key = keyAt(item.label, index)
        return (
          <div key={key} className={isNew(key) ? 'pier-view-item pd-up' : 'pier-view-item'}>
            {item.status === undefined ? null : <Status status={item.status} />}
            <span className="pier-view-label">
              <Inline text={item.label} />
            </span>
            {item.badge === undefined ? null : (
              <span className={`pd-badge ${BADGES[item.status ?? 'queued']}`}>{item.badge}</span>
            )}
          </div>
        )
      })}
    </div>
  )
}

const BADGES = {
  done: 'pd-badge-done',
  working: 'pd-badge-working',
  'needs-you': 'pd-badge-needs',
  failed: 'pd-badge-failed',
  queued: '',
} as const satisfies Record<UiStatus, string>

/** A row's state; a check draws itself and a failure pops when the state changes to them while on screen. */
function Status({ status, labelled = true }: { readonly status: UiStatus; readonly labelled?: boolean }) {
  const first = useRef(status)
  const changed = first.current !== status
  const icon = (
    <StatusIcon status={status} labelled={labelled} draw={changed && status === 'done'} className="pier-view-ic" />
  )
  return changed && status === 'failed' ? (
    <span key={status} className="pd-pop pier-view-pop">
      {icon}
    </span>
  ) : (
    icon
  )
}

/** Text with `backticks` set in monospace. */
export function Inline({ text }: { readonly text: string }) {
  const parts = text.split('`')
  if (parts.length < 3) return text
  return parts.map((part, index) =>
    index % 2 === 1 && index < parts.length - 1 ? (
      <code key={keyAt(part, index)} className="pier-view-code">
        {part}
      </code>
    ) : (
      <span key={keyAt(part, index)}>{part}</span>
    ),
  )
}

/** True for keys that were not there on the first render, so rows that arrive with an update rise in. */
function useArrivals(keys: readonly string[]): (key: string) => boolean {
  const initial = useRef<ReadonlySet<string> | null>(null)
  if (initial.current === null) initial.current = new Set(keys)
  const seen = initial.current
  return (key) => !seen.has(key)
}

function blockKey(block: Block, index: number): string {
  return block.type === 'columns' || block.type === 'text'
    ? `${block.type}:${index}`
    : `${block.type}:${block.title ?? index}`
}

function keyAt(label: string, index: number): string {
  return `${index}:${label}`
}
