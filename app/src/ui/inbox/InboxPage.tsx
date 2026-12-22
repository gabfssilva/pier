import '../nav.css'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { AskAnswer, InboxAction, InboxItem } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { command, inspectorOpenAtom, nowAtom, sidebarOpenAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { formatAge } from '../../state/format.ts'
import {
  ACTION_LABELS,
  type Answered,
  codeSpans,
  INBOX_TABS,
  type InboxTab,
  inboxAtom,
  inboxCommand,
  inTab,
  OUTCOME_BADGES,
  type Outcome,
  placeOf,
  STATUS_BADGES,
  subjectsLine,
  tabCount,
  useReportedCommand,
  withAnswered,
} from '../../state/inbox.ts'
import { Icon, Square, StatusIcon } from '../glyphs.tsx'
import { threadHref, useOpen } from '../links.tsx'
import { Present } from '../Present.tsx'
import { useChangedSinceMount } from '../presence.ts'
import { ShowSidebar } from '../Shell.tsx'
import { Detail } from './Detail.tsx'

/** How long an answered row shows how it was answered before it folds away. */
const HOLD_MS = 1800

/** The Inbox: what needs the user, what failed or was missed, and what finished, beside the detail of the one picked. */
export function InboxPage({ initial }: { readonly initial: string | null }) {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  const items = Option.getOrNull(AsyncResult.value(useAtomValue(inboxAtom)))
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(nowAtom)))
  const markRead = useReportedCommand(inboxCommand.markRead)
  const markAllRead = useReportedCommand(inboxCommand.markAllRead)
  const act = useReportedCommand(inboxCommand.act)
  const answerAsk = useCommand(command.answerAsk)
  const setInspectorOpen = useAtomSet(inspectorOpenAtom)
  const openPage = useOpen()
  const [tab, setTab] = useState<InboxTab>('all')
  const [picked, setPicked] = useState<string | null>(initial)
  const [answered, setAnswered] = useState<ReadonlyMap<string, Answered>>(new Map())
  const [folded, setFolded] = useState<ReadonlySet<string>>(new Set())
  const list = useRef<HTMLDivElement>(null)

  const all = withAnswered(items ?? [], answered, folded)
  const open = all.filter((item) => !answered.has(item.id))
  const visible = all.filter((item) => inTab(item, tab))
  const selectedId =
    picked !== null && (visible.some((item) => item.id === picked) || answered.has(picked))
      ? picked
      : (visible[0]?.id ?? null)
  const selected =
    selectedId === null ? null : (all.find((item) => item.id === selectedId) ?? answered.get(selectedId)?.item ?? null)

  useEffect(() => {
    if (selected !== null && !selected.read && !answered.has(selected.id)) {
      void markRead({ payload: { ids: [selected.id] } })
    }
  }, [selected?.id, selected?.read])

  function pick(id: string) {
    setPicked(id)
  }

  function onListKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const index = visible.findIndex((item) => item.id === selectedId)
    const next = visible[Math.max(0, Math.min(visible.length - 1, index + (event.key === 'ArrowDown' ? 1 : -1)))]
    if (next === undefined) return
    pick(next.id)
    list.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(next.id)}"]`)?.focus()
  }

  async function answer(item: InboxItem, reply: AskAnswer, outcome: Outcome) {
    if (item.ask === null || item.thread === null) return
    setPicked(item.id)
    setAnswered((current) => new Map([...current, [item.id, { item, outcome, at: Date.now() }]]))
    const result = await answerAsk({ payload: { threadId: item.thread.id, askId: item.ask.id, answer: reply } })
    if (Option.isNone(result)) {
      setAnswered((current) => new Map([...current].filter(([id]) => id !== item.id)))
      return
    }
    setTimeout(() => setFolded((current) => new Set([...current, item.id])), HOLD_MS)
  }

  function perform(item: InboxItem, action: InboxAction) {
    if (action === 'review-changes') return review(item)
    void act({ payload: { id: item.id, action } })
  }

  function review(item: InboxItem) {
    if (item.thread === null) return
    if (!item.read) void markRead({ payload: { ids: [item.id] } })
    setInspectorOpen(true)
    openPage({ href: threadHref(item.thread.id) })
  }

  return (
    <>
      <main className="pd-panel">
        <header
          className={sidebarOpen ? 'pd-header pd-header-list' : 'pd-header pd-header-list pier-collapsed-head'}
          data-pier-drag=""
        >
          {sidebarOpen ? null : <ShowSidebar />}
          <h1 className="pd-header-title">Inbox</h1>
          <div className="pd-tabs nav-inbox-tabs" role="tablist" aria-label="Filter">
            {INBOX_TABS.map(({ value, label }) => (
              <button
                key={value}
                type="button"
                role="tab"
                className="pd-tab"
                aria-selected={tab === value}
                onClick={() => setTab(value)}
              >
                {label}
                <TabCount value={value === 'all' ? all.length : tabCount(open, value)} />
              </button>
            ))}
          </div>
          <span className="pd-spacer" />
          <button type="button" className="pd-btn" onClick={() => void markAllRead({ payload: undefined })}>
            Mark all read
          </button>
        </header>
        {/* biome-ignore lint/a11y/useSemanticElements: Present wraps each row in a div for its motion, which a <ul> can't hold. */}
        <div ref={list} className="nav-inbox-list" role="list" aria-label="Inbox items" onKeyDown={onListKey}>
          {items !== null && visible.length === 0 ? <p className="nav-inbox-empty pd-up">{EMPTY[tab]}</p> : null}
          <Present items={visible} keyOf={(item) => item.id} leave="nav-inbox-fold">
            {(item) => (
              <Row
                item={item}
                answer={answered.get(item.id) ?? null}
                current={item.id === selectedId}
                now={now}
                onPick={() => pick(item.id)}
                onAction={(action) => perform(item, action)}
              />
            )}
          </Present>
        </div>
      </main>
      <aside className="pd-panel nav-inbox-aside" aria-label="Details">
        {selected === null ? null : (
          <Detail
            key={selected.id}
            item={selected}
            answer={answered.get(selected.id) ?? null}
            onAnswer={(reply, outcome) => void answer(selected, reply, outcome)}
            onAction={(action) => perform(selected, action)}
          />
        )}
      </aside>
    </>
  )
}

const EMPTY = {
  all: 'No items',
  'needs-you': 'Nothing needs you',
  failed: 'Nothing failed',
  done: 'Nothing finished',
} as const satisfies Record<InboxTab, string>

function TabCount({ value }: { readonly value: number }) {
  const changed = useChangedSinceMount(value)
  return (
    <span key={value} className={changed ? 'pd-tab-count pd-pop' : 'pd-tab-count'}>
      {value}
    </span>
  )
}

function Row({
  item,
  answer,
  current,
  now,
  onPick,
  onAction,
}: {
  readonly item: InboxItem
  readonly answer: Answered | null
  readonly current: boolean
  readonly now: number | null
  readonly onPick: () => void
  readonly onAction: (action: InboxAction) => void
}) {
  const place = placeOf(item)
  const badge = STATUS_BADGES[item.status]
  return (
    // biome-ignore lint/a11y/useSemanticElements: the row sits in Present's wrapper div, not in a <ul>.
    <div role="listitem" className="nav-inbox-row" aria-current={current ? 'true' : undefined}>
      <span className="nav-inbox-glyph">
        {answer === null ? <ItemGlyph item={item} /> : <StatusIcon status="done" labelled={false} draw />}
      </span>
      <div className="nav-inbox-main">
        <button type="button" className="nav-inbox-hit" data-item={item.id} onClick={onPick} onFocus={onPick}>
          {item.title}
        </button>
        <RowDetail item={item} />
      </div>
      {answer === null && item.action !== null ? <ActionButton action={item.action} onAction={onAction} /> : null}
      <span className="nav-inbox-place">
        {place === null ? null : (
          <>
            <Square color={place.color} />
            <span>{place.name}</span>
          </>
        )}
      </span>
      <span className="nav-inbox-age">{now === null ? '' : formatAge(item.at, now)}</span>
      <span className="nav-inbox-badge">
        {answer === null ? (
          <span className={badge.className}>{badge.label}</span>
        ) : (
          <span className="pd-badge pd-up">{OUTCOME_BADGES[answer.outcome]}</span>
        )}
      </span>
    </div>
  )
}

function ActionButton({
  action,
  onAction,
}: {
  readonly action: InboxAction
  readonly onAction: (action: InboxAction) => void
}) {
  return (
    <button
      type="button"
      className="pd-btn pd-btn-secondary pd-btn-sm nav-inbox-action"
      onClick={() => onAction(action)}
    >
      {ACTION_LABELS[action]}
    </button>
  )
}

/** The row's glyph: the state the badge names, drawn as the sidebar draws a thread's. */
function ItemGlyph({ item }: { readonly item: InboxItem }) {
  switch (item.status) {
    case 'needs-you':
      return <StatusIcon status="needs-you" labelled={false} />
    case 'failed':
      return <StatusIcon status="failed" labelled={false} />
    case 'missed':
      return <StatusIcon status="queued" labelled={false} />
    case 'done':
      return <StatusIcon status="done" labelled={false} />
  }
}

/** The line under a row's title: that it woke from snooze, the approval's first call, or the item's detail. */
function RowDetail({ item }: { readonly item: InboxItem }) {
  if (item.woke) {
    return (
      <span className="nav-inbox-detail nav-inbox-woke">
        <Icon name="snooze" size="xs" />
        Woke from snooze
      </span>
    )
  }
  if (item.ask?._tag === 'Permission') {
    const line = subjectsLine(item.ask.subjects)
    return line === null ? null : (
      <span className="nav-inbox-detail">
        <span className="pd-mono">{line.first}</span>
        {line.more === 0 ? null : ` + ${line.more} more`}
      </span>
    )
  }
  return item.detail === null ? null : (
    <span className="nav-inbox-detail">
      {codeSpans(item.detail).map((part, index) =>
        part.code ? (
          <span key={index} className="pd-mono">
            {part.text}
          </span>
        ) : (
          part.text
        ),
      )}
    </span>
  )
}
