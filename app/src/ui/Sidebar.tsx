import './nav.css'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { Project, Sidebar as SidebarData, ThreadStatus, ThreadSummary } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { router, usePathname } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { command, sidebarAtom, sidebarOpenAtom } from '../state/atoms.ts'
import { useCommand } from '../state/commands.ts'
import { openSettingsWindow, pickFolder } from '../state/connection.ts'
import { inboxAtom, unreadCount } from '../state/inbox.ts'
import { paletteOpenAtom, searchQueryAtom } from '../state/search.ts'
import { threadRows } from '../state/sidebar.ts'
import { runningCountAtom, WORKFLOWS_HREF } from '../state/workflows.ts'
import { Icon, Square, StatusIcon } from './glyphs.tsx'
import { AppLink, newThreadHref, threadHref, useOpen } from './links.tsx'
import { Present } from './Present.tsx'
import { useChangedSinceMount } from './presence.ts'
import { UpdateCard } from './UpdateCard.tsx'

/** The 256px column on the backdrop: window controls, Search, destinations, pinned threads, projects and the account row. */
export function Sidebar() {
  const result = useAtomValue(sidebarAtom)
  const data = Option.getOrNull(AsyncResult.value(result))
  const inbox = Option.getOrNull(AsyncResult.value(useAtomValue(inboxAtom)))
  const workflowsRunning = useAtomValue(runningCountAtom)
  const setOpen = useAtomSet(sidebarOpenAtom)
  const setPaletteOpen = useAtomSet(paletteOpenAtom)
  const setQuery = useAtomSet(searchQueryAtom)
  const pathname = usePathname()
  const addProject = useCommand(command.addProject)
  const open = useOpen()
  const pinned = data?.pinned ?? []

  async function onAddFolder() {
    const path = await pickFolder()
    if (path === null) return
    const added = await addProject({ payload: { path } })
    if (Option.isSome(added)) open({ href: newThreadHref(added.value) })
  }

  return (
    <nav className="pd-sidebar" aria-label="Sidebar">
      <div className="pd-traffic" data-pier-drag="">
        <TrafficLights />
        <span className="pd-spacer" />
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Collapse sidebar"
          onClick={() => setOpen(false)}
        >
          <Icon name="sidebar" />
        </button>
      </div>
      <button
        type="button"
        className="pd-side-search nav-side-search"
        aria-keyshortcuts="Meta+K"
        onClick={() => {
          setQuery('')
          setPaletteOpen(true)
        }}
      >
        <Icon name="search" size="xs" />
        <span className="nav-side-search-label">Search</span>
        <kbd className="pd-kbd">⌘K</kbd>
      </button>
      <div className="pd-nav">
        <AppLink className="pd-nav-item" href="/" current={pathname === '/'}>
          <Icon name="new-thread" size="sm" />
          <span className="pd-nav-text">New thread</span>
          <kbd className="pd-kbd pd-kbd-bare">⌘N</kbd>
        </AppLink>
        <AppLink className="pd-nav-item" href="/inbox" current={pathname === '/inbox'}>
          <Icon name="inbox" size="sm" />
          <span className="pd-nav-text">Inbox</span>
          <Count value={inbox === null ? 0 : unreadCount(inbox)} />
        </AppLink>
        <AppLink className="pd-nav-item" href={WORKFLOWS_HREF} current={pathname.startsWith(WORKFLOWS_HREF)}>
          <Icon name="workflows" size="sm" />
          <span className="pd-nav-text">Workflows</span>
          {workflowsRunning === 0 ? null : <span className="pd-nav-meta pd-fade">{workflowsRunning} running</span>}
        </AppLink>
        <AppLink className="pd-nav-item" href="/apps" current={pathname.startsWith('/apps')}>
          <Icon name="apps" size="sm" />
          <span className="pd-nav-text">Apps</span>
        </AppLink>
      </div>
      <div className="pd-fold pier-side-fold" data-open={pinned.length > 0}>
        <div>
          <div className="pd-nav">
            <div className="pd-nav-label">Pinned</div>
            <Present items={pinned} keyOf={({ thread }) => thread.id}>
              {({ thread, color }) => (
                <AppLink
                  className="pd-nav-item"
                  href={threadHref(thread.id)}
                  current={pathname === threadHref(thread.id)}
                >
                  <span className="pd-nav-mark" aria-hidden="true">
                    <Square color={color} />
                  </span>
                  <span className="pd-nav-text">{thread.title}</span>
                </AppLink>
              )}
            </Present>
          </div>
        </div>
      </div>
      <div className="pd-nav pier-side-projects">
        <div className="pd-nav-label">
          <span className="pd-spacer">Projects</span>
          <button type="button" className="pd-side-btn" aria-label="Add folder" onClick={() => void onAddFolder()}>
            <Icon name="plus" size="sm" />
          </button>
        </div>
        <div className="pier-side-list">{data === null ? null : <Projects data={data} pathname={pathname} />}</div>
        <AppLink className="pd-nav-item" href="/snoozed" current={pathname === '/snoozed'}>
          <Icon name="snooze" size="sm" />
          <span className="pd-nav-text">Snoozed</span>
          <Count value={data?.snoozed ?? 0} />
        </AppLink>
        <AppLink className="pd-nav-item" href="/settled" current={pathname === '/settled'}>
          <Icon name="settle" size="sm" />
          <span className="pd-nav-text">Settled</span>
          <Count value={data?.settled ?? 0} />
        </AppLink>
      </div>
      <UpdateCard />
      <div className="pd-side-foot">
        <span className="pd-avatar" aria-hidden="true">
          {data === null ? '' : initial(data.account.name)}
        </span>
        <span className="pd-spacer">{data?.account.name ?? ''}</span>
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Settings"
          aria-keyshortcuts="Meta+Comma"
          title="Settings ⌘,"
          onClick={openSettings}
        >
          <Icon name="settings" />
        </button>
      </div>
    </nav>
  )
}

/** The three window controls; in the desktop shell the real ones sit in their place. */
export function TrafficLights() {
  return (
    <span className="pd-traffic-lights" aria-hidden="true">
      <span />
      <span />
      <span />
    </span>
  )
}

export function openSettings() {
  if (!openSettingsWindow()) router.push('/settings/models')
}

function Projects({ data, pathname }: { readonly data: SidebarData; readonly pathname: string }) {
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(new Set())
  const threads = data.projects.flatMap((project) => project.threads)
  const previous = useRef<ReadonlyMap<string, ThreadStatus>>(new Map())
  const finished = new Set(
    threads
      .filter((thread) => thread.status === 'done' && previous.current.get(thread.id) === 'working')
      .map((thread) => thread.id),
  )
  useEffect(() => {
    previous.current = new Map(threads.map((thread) => [thread.id, thread.status]))
  })

  function toggle(project: Project) {
    const next = new Set(collapsed)
    if (!next.delete(project.path)) next.add(project.path)
    setCollapsed(next)
  }

  return (
    <Present items={data.projects} keyOf={(project) => project.path}>
      {(project) => (
        <ProjectGroup
          project={project}
          open={!collapsed.has(project.path)}
          onToggle={() => toggle(project)}
          pathname={pathname}
          finished={finished}
        />
      )}
    </Present>
  )
}

/** A project's row and, folding under it, its threads. */
function ProjectGroup({
  project,
  open,
  onToggle,
  pathname,
  finished,
}: {
  readonly project: Project
  readonly open: boolean
  readonly onToggle: () => void
  readonly pathname: string
  readonly finished: ReadonlySet<string>
}) {
  return (
    <div className="pd-nav">
      <button type="button" className="pd-nav-item pd-project" aria-expanded={open} onClick={onToggle}>
        <Icon name="caret-down" size="xs" className="pd-caret" />
        <Square color={project.color} />
        <span className="pd-nav-text">{project.name}</span>
        {open ? (
          project.branch === null ? null : (
            <span key="branch" className="pd-branch pd-fade">
              {project.branch}
            </span>
          )
        ) : project.threads.length === 0 ? null : (
          <span key="count" className="pd-nav-meta pd-fade">
            {project.threads.length}
          </span>
        )}
      </button>
      <div className="pd-fold">
        <div>
          <div className="pd-nav">
            <Present items={threadRows(project.threads)} keyOf={({ thread }) => thread.id}>
              {({ thread, depth }) => (
                <ThreadRow
                  thread={thread}
                  child={depth === 1}
                  current={pathname === threadHref(thread.id)}
                  draw={finished.has(thread.id)}
                />
              )}
            </Present>
          </div>
        </div>
      </div>
    </div>
  )
}

function ThreadRow({
  thread,
  child,
  current,
  draw,
}: {
  readonly thread: ThreadSummary
  readonly child: boolean
  readonly current: boolean
  readonly draw: boolean
}) {
  return (
    <AppLink
      className={child ? 'pd-nav-item pd-thread pd-thread-child' : 'pd-nav-item pd-thread'}
      href={threadHref(thread.id)}
      current={current}
    >
      <span className="pd-nav-text">{thread.title}</span>
      {thread.worktree ? <Icon name="worktree" size="xs" className="pier-worktree" label="Own worktree" /> : null}
      <RowStatus status={thread.status} draw={draw} />
    </AppLink>
  )
}

/** A row's status icon; a new status pops in, except done, whose check draws itself. */
function RowStatus({ status, draw }: { readonly status: ThreadStatus; readonly draw: boolean }) {
  const changed = useChangedSinceMount(status)
  return (
    <span key={status} className={changed && status !== 'done' ? 'pier-status pd-swap' : 'pier-status'}>
      <StatusIcon status={status} draw={draw} />
    </span>
  )
}

/** A count beside a destination; it pops when it changes and is gone at zero. */
function Count({ value }: { readonly value: number }) {
  const changed = useChangedSinceMount(value)
  return value === 0 ? null : (
    <span key={value} className={changed ? 'pd-nav-meta pd-pop' : 'pd-nav-meta'}>
      {value}
    </span>
  )
}

function initial(name: string): string {
  return name.trim().charAt(0).toUpperCase()
}
