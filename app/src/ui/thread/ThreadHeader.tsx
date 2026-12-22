import { useAtom, useAtomValue } from '@effect/atom-react'
import type { ThreadMeta } from '@pier/protocol'
import { Option } from 'effect'
import { type KeyboardEvent, useState } from 'react'
import { command, inspectorOpenAtom, sidebarOpenAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { formatTime } from '../../state/format.ts'
import { Icon, Square } from '../glyphs.tsx'
import { AppLink, newThreadHref, threadHref, useOpen } from '../links.tsx'
import { Menu, MenuItem, MenuSeparator } from '../Menu.tsx'
import { useChangedSinceMount } from '../presence.ts'
import { ShowSidebar } from '../Shell.tsx'

/** The thread's 48px header: where it lives, its branch, and Pin, Fork, Snooze, Settle and the Inspector toggle. */
export function ThreadHeader({ meta }: { readonly meta: ThreadMeta }) {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  const [inspector, setInspector] = useAtom(inspectorOpenAtom)
  const setPinned = useCommand(command.setPinned)
  const fork = useCommand(command.fork)
  const settle = useCommand(command.settle)
  const open = useOpen()
  const threadId = meta.id

  async function onFork() {
    const forked = await fork({ payload: { threadId, entryId: null } })
    if (Option.isSome(forked)) open({ href: threadHref(forked.value) })
  }

  return (
    <header className={sidebarOpen ? 'pd-header' : 'pd-header pier-collapsed-head'} data-pier-drag="">
      {sidebarOpen ? null : <ShowSidebar />}
      <nav className="pd-crumbs" aria-label="Breadcrumb">
        {meta.parent === null ? (
          <>
            <Square color={meta.color} />
            <AppLink className="pd-crumb" href={newThreadHref(meta.project)}>
              {meta.projectName}
            </AppLink>
          </>
        ) : (
          <AppLink className="pd-crumb" href={threadHref(meta.parent.id)}>
            {meta.parent.title}
          </AppLink>
        )}
        <span className="pd-crumb-sep" aria-hidden="true">
          /
        </span>
        <Title meta={meta} />
      </nav>
      {meta.worktree ? <Icon name="worktree" size="xs" className="pier-worktree" label="Own worktree" /> : null}
      {meta.branch === null ? null : <span className="pd-branch">{meta.branch}</span>}
      <span className="pd-spacer" />
      <div className="pd-header-actions">
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Pin"
          aria-pressed={meta.pinned}
          onClick={() => void setPinned({ payload: { threadId, pinned: !meta.pinned } })}
        >
          <Icon name="pin" />
        </button>
        <button type="button" className="pd-btn pd-btn-icon" aria-label="Fork" onClick={() => void onFork()}>
          <Icon name="fork" />
        </button>
        <SnoozeButton meta={meta} />
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Settle"
          aria-keyshortcuts="Meta+Shift+S"
          aria-pressed={meta.settled}
          onClick={() => void settle({ payload: { threadId, settled: !meta.settled } })}
        >
          <Icon name="settle" />
        </button>
      </div>
      <button
        type="button"
        className="pd-btn pd-btn-icon pier-inspector-toggle"
        aria-label="Inspector"
        aria-keyshortcuts="Meta+J"
        aria-pressed={inspector}
        onClick={() => setInspector(!inspector)}
      >
        <Icon name="inspector" />
      </button>
    </header>
  )
}

/** The thread's title; a double-click, or Enter while it has focus, renames the thread in place. */
function Title({ meta }: { readonly meta: ThreadMeta }) {
  const rename = useCommand(command.rename)
  const [editing, setEditing] = useState(false)
  // A title pi generates, or a rename, fades in over the old one.
  const titleChanged = useChangedSinceMount(meta.title)

  if (!editing) {
    return (
      <h1
        key={meta.title}
        className={titleChanged ? 'pd-header-title pd-fade' : 'pd-header-title'}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the title is focusable so the keyboard can rename it too.
        tabIndex={0}
        onDoubleClick={() => setEditing(true)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter') return
          event.preventDefault()
          setEditing(true)
        }}
      >
        {meta.title}
      </h1>
    )
  }

  function save(value: string) {
    setEditing(false)
    const title = value.trim()
    if (title !== '' && title !== meta.title) void rename({ payload: { threadId: meta.id, title } })
  }

  function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Enter') save(event.currentTarget.value)
    else if (event.key === 'Escape') setEditing(false)
  }

  return (
    <input
      className="pd-header-title pier-title-input"
      aria-label="Thread title"
      defaultValue={meta.title}
      // biome-ignore lint/a11y/noAutofocus: the field appears because the user asked to rename.
      autoFocus
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={onKeyDown}
      onBlur={(event) => save(event.currentTarget.value)}
    />
  )
}

function SnoozeButton({ meta }: { readonly meta: ThreadMeta }) {
  const snooze = useCommand(command.snooze)
  const threadId = meta.id
  const until = (at: number) => void snooze({ payload: { threadId, until: at } })
  const now = new Date()
  return (
    <Menu
      label="Snooze"
      align="end"
      trigger={(props) => (
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label={meta.snoozedUntil === null ? 'Snooze' : `Snoozed until ${formatTime(meta.snoozedUntil)}`}
          aria-pressed={meta.snoozedUntil !== null}
          {...props}
        >
          <Icon name="snooze" />
        </button>
      )}
    >
      <MenuItem onSelect={() => until(now.getTime() + 3 * 3_600_000)}>For 3 hours</MenuItem>
      <MenuItem onSelect={() => until(nextMorning(now, 1))} meta="09:00">
        Tomorrow
      </MenuItem>
      <MenuItem onSelect={() => until(nextMonday(now))} meta="Mon 09:00">
        Next week
      </MenuItem>
      {meta.snoozedUntil === null ? null : (
        <>
          <MenuSeparator />
          <MenuItem onSelect={() => void snooze({ payload: { threadId, until: null } })}>Unsnooze</MenuItem>
        </>
      )}
    </Menu>
  )
}

function nextMorning(from: Date, days: number): number {
  const date = new Date(from)
  date.setDate(date.getDate() + days)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}

function nextMonday(from: Date): number {
  return nextMorning(from, (1 - from.getDay() + 7) % 7 || 7)
}
