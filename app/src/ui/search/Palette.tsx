import '../nav.css'
import { useAtom, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { ThreadHit, ThreadId, ThreadMeta } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { usePathname } from 'expo-router'
import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { command, sidebarAtom, threadAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { formatUpcoming } from '../../state/format.ts'
import { threadOfPath, useReportedCommand } from '../../state/inbox.ts'
import type { PaletteCommand, PaletteRow, PaletteSection } from '../../state/search.ts'
import {
  commandLabel,
  commandsFor,
  highlight,
  moveSelection,
  paletteOpenAtom,
  searchQueryAtom,
  searchResultsAtom,
  snoozeChoices,
} from '../../state/search.ts'
import { workflowHref, workflowsBoardAtom, workflowsCommand } from '../../state/workflows.ts'
import { Icon, Square } from '../glyphs.tsx'
import { newThreadHref, threadHref, useOpen } from '../links.tsx'
import { usePresence } from '../presence.ts'
import { useOpenPreview } from '../views/ThreadViews.tsx'

/** The Search and commands palette over the panels. ⌘K opens and closes it; it opens empty each time. */
export function Palette() {
  const [open, setOpen] = useAtom(paletteOpenAtom)
  const setQuery = useAtomSet(searchQueryAtom)
  const presence = usePresence(open)

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (!event.metaKey || event.shiftKey || event.altKey || event.key.toLowerCase() !== 'k') return
      event.preventDefault()
      if (!open) setQuery('')
      setOpen(!open)
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  if (!presence.shown) return null
  return (
    <div
      className={presence.leaving ? 'nav-palette pd-leave' : 'nav-palette pd-fade'}
      onAnimationEnd={presence.onAnimationEnd}
    >
      <div className="nav-palette-scrim" aria-hidden="true" onPointerDown={() => setOpen(false)} />
      <InView onClose={() => setOpen(false)} />
    </div>
  )
}

/** The thread in view, if any, which the thread's own commands act on. */
function InView({ onClose }: { readonly onClose: () => void }) {
  const threadId = threadOfPath(usePathname())
  return threadId === null ? (
    <Dialog thread={null} onClose={onClose} />
  ) : (
    <WithThread threadId={threadId} onClose={onClose} />
  )
}

function WithThread({ threadId, onClose }: { readonly threadId: ThreadId; readonly onClose: () => void }) {
  const state = Option.getOrNull(AsyncResult.value(useAtomValue(threadAtom(threadId))))
  return <Dialog thread={state?._tag === 'Ready' ? state.view.meta : null} onClose={onClose} />
}

/** Messages lists every thread whose messages hold the query; Snooze offers when the thread comes back. */
type Page = 'root' | 'messages' | 'snooze'

function Dialog({ thread, onClose }: { readonly thread: ThreadMeta | null; readonly onClose: () => void }) {
  const [query, setQuery] = useAtom(searchQueryAtom)
  const results = Option.getOrNull(AsyncResult.value(useAtomValue(searchResultsAtom)))
  const sidebar = Option.getOrNull(AsyncResult.value(useAtomValue(sidebarAtom)))
  const board = Option.getOrNull(AsyncResult.value(useAtomValue(workflowsBoardAtom)))
  const snooze = useCommand(command.snooze)
  const settle = useCommand(command.settle)
  const runWorkflow = useReportedCommand(workflowsCommand.runWorkflow)
  const openPreview = useOpenPreview()
  const open = useOpen()
  const [page, setPage] = useState<Page>('root')
  const [selected, setSelected] = useState(0)
  const [now] = useState(() => new Date())

  const sections = sectionsOf()
  const rows = sections.flatMap((section) => section.rows)
  const active = rows.length === 0 ? -1 : Math.min(selected, rows.length - 1)

  function sectionsOf(): readonly PaletteSection[] {
    switch (page) {
      case 'messages':
        return [{ label: 'Messages', rows: (results?.messages ?? []).map((hit) => ({ _tag: 'Thread', hit })) }]
      case 'snooze':
        return thread === null
          ? []
          : [
              {
                label: 'Snooze this thread',
                rows: snoozeChoices(thread.id, now).map((choice) => ({ _tag: 'Command', command: choice })),
              },
            ]
      case 'root': {
        const idle = query.trim() === ''
        const messages = results?.messages.length ?? 0
        const threads: readonly PaletteRow[] = [
          ...(results?.threads ?? []).map((hit): PaletteRow => ({ _tag: 'Thread', hit })),
          ...(idle || messages === 0 ? [] : [{ _tag: 'Messages', count: messages } as const]),
        ]
        const commands = commandsFor(
          {
            projects: sidebar?.projects ?? [],
            thread: thread === null ? null : { id: thread.id, project: thread.project, settled: thread.settled },
            workflows: (board?.workflows ?? []).flatMap((workflow) =>
              workflow.error === null ? [{ id: workflow.id, name: workflow.name }] : [],
            ),
          },
          query,
        ).map((entry): PaletteRow => ({ _tag: 'Command', command: entry }))
        return [
          ...(threads.length === 0 ? [] : [{ label: idle ? 'Recent' : 'Threads', rows: threads }]),
          ...(commands.length === 0 ? [] : [{ label: 'Commands', rows: commands }]),
        ]
      }
    }
  }

  function go(next: Page) {
    setPage(next)
    setSelected(0)
  }

  function activate(row: PaletteRow | undefined) {
    if (row === undefined) return
    switch (row._tag) {
      case 'Thread':
        onClose()
        open({ href: threadHref(row.hit.id) })
        return
      case 'Messages':
        return go('messages')
      case 'Command':
        return perform(row.command)
    }
  }

  function perform(entry: PaletteCommand) {
    switch (entry._tag) {
      case 'OpenPreview':
        onClose()
        openPreview(entry.threadId, null)
        return
      case 'Snooze':
        return go('snooze')
      case 'NewThread':
        onClose()
        open({ href: newThreadHref(entry.path) })
        return
      case 'SnoozeUntil':
        onClose()
        void snooze({ payload: { threadId: entry.threadId, until: entry.at } })
        return
      case 'Settle':
        onClose()
        void settle({ payload: { threadId: entry.threadId, settled: true } })
        return
      case 'RunWorkflow':
        onClose()
        void runWorkflow({ payload: { workflowId: entry.id } }).then((run) => {
          if (Option.isSome(run)) open({ href: workflowHref(entry.id, run.value) })
        })
        return
    }
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    switch (event.key) {
      case 'ArrowDown':
      case 'ArrowUp':
        event.preventDefault()
        setSelected(moveSelection(active, rows.length, event.key === 'ArrowDown' ? 1 : -1))
        return
      case 'Enter':
        event.preventDefault()
        activate(rows[active])
        return
      case 'Escape':
        event.preventDefault()
        if (page === 'root') onClose()
        else go('root')
        return
    }
  }

  return (
    <div className="nav-palette-box">
      <div
        className="nav-palette-dialog pd-up"
        role="dialog"
        aria-label="Search and commands"
        onMouseDown={(event) => {
          if (!(event.target instanceof HTMLInputElement)) event.preventDefault()
        }}
      >
        <label className="nav-palette-field">
          <Icon name="search" size="sm" />
          <span className="pd-sr">Search threads and commands</span>
          <input
            type="text"
            role="combobox"
            aria-expanded="true"
            aria-controls="nav-palette-list"
            aria-activedescendant={active === -1 ? undefined : `nav-option-${active}`}
            placeholder="Search"
            // biome-ignore lint/a11y/noAutofocus: the palette opens to be typed into.
            autoFocus
            value={query}
            onChange={(event) => {
              if (page === 'snooze') setPage('root')
              setQuery(event.target.value)
              setSelected(0)
            }}
            onKeyDown={onKeyDown}
          />
        </label>
        <Options sections={sections} active={active} query={query} onHover={setSelected} onActivate={activate} />
        <footer className="nav-palette-foot">
          <span>
            <kbd className="pd-kbd">↑</kbd>
            <kbd className="pd-kbd">↓</kbd>Move
          </span>
          <span>
            <kbd className="pd-kbd">↵</kbd>Open
          </span>
          <span>
            <kbd className="pd-kbd">esc</kbd>
            {page === 'root' ? 'Close' : 'Back'}
          </span>
        </footer>
      </div>
    </div>
  )
}

/** The results under their headings, with one highlight that slides to the selected row. */
function Options({
  sections,
  active,
  query,
  onHover,
  onActivate,
}: {
  readonly sections: readonly PaletteSection[]
  readonly active: number
  readonly query: string
  readonly onHover: (index: number) => void
  readonly onActivate: (row: PaletteRow) => void
}) {
  const list = useRef<HTMLDivElement>(null)
  const glow = useRef<HTMLSpanElement>(null)
  const placed = useRef(false)

  // The highlight's place comes from the laid-out row, so it is measured; its first placement doesn't slide.
  useLayoutEffect(() => {
    const row = list.current?.querySelector<HTMLElement>('[role="option"][aria-selected="true"]')
    const element = glow.current
    if (element === null) return
    element.hidden = row == null
    if (row == null) return
    element.toggleAttribute('data-still', !placed.current)
    element.style.height = `${row.offsetHeight}px`
    element.style.transform = `translateY(${row.offsetTop}px)`
    placed.current = true
    row.scrollIntoView({ block: 'nearest' })
  })

  const starts = sections.map((_, index) =>
    sections.slice(0, index).reduce((count, section) => count + section.rows.length, 0),
  )

  return (
    <div ref={list} id="nav-palette-list" className="nav-palette-list" role="listbox" aria-label="Results">
      <span ref={glow} className="nav-palette-glow" aria-hidden="true" />
      {sections.map((section, sectionIndex) => (
        // biome-ignore lint/a11y/useSemanticElements: a group of options in a listbox, not a form's fieldset.
        <div key={section.label} role="group" aria-label={section.label}>
          <div className="nav-palette-label" role="presentation">
            {section.label}
          </div>
          {section.rows.map((row, rowIndex) => {
            const index = (starts[sectionIndex] ?? 0) + rowIndex
            return (
              // biome-ignore lint/a11y/useKeyWithClickEvents: the keyboard picks options through the field (aria-activedescendant).
              <div
                key={rowKey(row)}
                id={`nav-option-${index}`}
                className="nav-option"
                role="option"
                aria-selected={index === active}
                tabIndex={-1}
                onMouseMove={() => {
                  if (index !== active) onHover(index)
                }}
                onClick={() => onActivate(row)}
              >
                <Row row={row} query={query} />
              </div>
            )
          })}
        </div>
      ))}
    </div>
  )
}

function Row({ row, query }: { readonly row: PaletteRow; readonly query: string }): ReactNode {
  switch (row._tag) {
    case 'Thread':
      return <ThreadRow hit={row.hit} query={query} />
    case 'Messages':
      return (
        <>
          <MessagesGlyph />
          <span className="nav-option-name">Messages</span>
          <span className="nav-option-text nav-option-quiet">
            ‘{query.trim()}’ appears in {row.count} {row.count === 1 ? 'thread' : 'threads'}
          </span>
        </>
      )
    case 'Command':
      return <CommandRow command={row.command} />
  }
}

function ThreadRow({ hit, query }: { readonly hit: ThreadHit; readonly query: string }) {
  const badge = badgeOf(hit)
  return (
    <>
      <span className="pd-nav-mark" aria-hidden="true">
        <Square color={hit.color} />
      </span>
      {hit.match._tag === 'Content' ? (
        <>
          <span className="nav-option-name">{hit.title}</span>
          <span className={hit.match.code ? 'nav-option-text nav-option-code' : 'nav-option-text nav-option-quiet'}>
            {hit.match.excerpt}
          </span>
        </>
      ) : (
        <span className="nav-option-text">
          {hit.match._tag === 'Recent'
            ? hit.title
            : highlight(hit.title, query).map((part, index) =>
                part.match ? (
                  <mark key={index} className="nav-option-match">
                    {part.text}
                  </mark>
                ) : (
                  part.text
                ),
              )}
        </span>
      )}
      {badge === null ? null : <span className={badge.className}>{badge.label}</span>}
    </>
  )
}

function CommandRow({ command: entry }: { readonly command: PaletteCommand }) {
  switch (entry._tag) {
    case 'NewThread':
      return (
        <>
          <Icon name="new-thread" size="sm" />
          <span className="nav-option-text">{commandLabel(entry)}</span>
          <span className="nav-option-key">⌘N</span>
        </>
      )
    case 'RunWorkflow':
      return (
        <>
          <Icon name="workflows" size="sm" />
          <span className="nav-option-text">
            Run workflow <span className="pd-mono">{entry.name}</span>
          </span>
        </>
      )
    case 'OpenPreview':
      return (
        <>
          <PreviewGlyph />
          <span className="nav-option-text">{commandLabel(entry)}</span>
        </>
      )
    case 'Snooze':
      return (
        <>
          <Icon name="snooze" size="sm" />
          <span className="nav-option-text">{commandLabel(entry)}</span>
        </>
      )
    case 'SnoozeUntil':
      return (
        <>
          <Icon name="snooze" size="sm" />
          <span className="nav-option-text">{commandLabel(entry)}</span>
          <span className="nav-option-key">{formatUpcoming(entry.at, Date.now())}</span>
        </>
      )
    case 'Settle':
      return (
        <>
          <Icon name="settle" size="sm" />
          <span className="nav-option-text">{commandLabel(entry)}</span>
          <span className="nav-option-key">⌘⇧S</span>
        </>
      )
  }
}

/** A window with a play mark, for Open Preview; the DS has no such icon. */
function PreviewGlyph() {
  return (
    <svg className="pd-ic pd-ic-sm" viewBox="0 0 24 24" aria-hidden="true">
      <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" />
      <path d="M3.5 8.5h17M10 12.5l4 2.5-4 2.5z" />
    </svg>
  )
}

/** A speech bubble, for the row that lists every message match; the DS has no such icon. */
function MessagesGlyph() {
  return (
    <svg className="pd-ic pd-ic-sm" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 5.5h14a1 1 0 0 1 1 1V15a1 1 0 0 1-1 1h-8l-4 3.5V16H5a1 1 0 0 1-1-1V6.5a1 1 0 0 1 1-1zM8 9.5h8M8 12.5h5" />
    </svg>
  )
}

function badgeOf(hit: ThreadHit): { readonly label: string; readonly className: string } | null {
  if (hit.shelf === 'settled') return { label: 'Settled', className: 'pd-badge' }
  if (hit.shelf === 'snoozed') return { label: 'Snoozed', className: 'pd-badge' }
  switch (hit.status) {
    case 'needs-you':
      return { label: 'Needs you', className: 'pd-badge pd-badge-needs' }
    case 'failed':
      return { label: 'Failed', className: 'pd-badge pd-badge-failed' }
    case 'working':
      return { label: 'Working', className: 'pd-badge pd-badge-working' }
    case 'done':
    case 'queued':
      return null
  }
}

function rowKey(row: PaletteRow): string {
  switch (row._tag) {
    case 'Thread':
      return `thread:${row.hit.id}`
    case 'Messages':
      return 'messages'
    case 'Command':
      switch (row.command._tag) {
        case 'RunWorkflow':
          return `workflow:${row.command.id}`
        case 'NewThread':
          return `new:${row.command.path}`
        default:
          return commandLabel(row.command)
      }
  }
}
