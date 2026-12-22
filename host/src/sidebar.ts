import type {
  ProjectColor,
  ShelfItem,
  Sidebar,
  ThreadId,
  ThreadShelf,
  ThreadStatus,
  ThreadSummary,
} from '@pier/protocol'
import type { Layout } from './Git.ts'
import type { SessionIndex } from './Sessions.ts'
import type { StateData } from './State.ts'

/** A thread as the sidebar knows it, from its session file or from its running pi process. */
export type ThreadRecord = {
  readonly id: ThreadId
  readonly title: string
  readonly cwd: string
  readonly updatedAt: number
  /** Unix milliseconds the session started. */
  readonly createdAt: number
  readonly status: ThreadStatus
  readonly parentId: ThreadId | null
  /** The parent started this thread as a child thread, rather than forking it. */
  readonly spawned: boolean
}

/** What a running thread reports; it overrides the session file. */
export type LiveSummary = {
  readonly status: ThreadStatus
  readonly title: string
  readonly cwd: string
  readonly updatedAt: number
  /** The parent of a child thread, which pi may not have written yet. */
  readonly parentId: ThreadId | null
}

/** What the sidebar is built from; `layouts` has an entry for every folder that exists, null outside git. */
export type SidebarInput = {
  readonly threads: readonly ThreadRecord[]
  readonly state: StateData
  readonly layouts: ReadonlyMap<string, Layout | null>
  readonly account: string
  /** Unix milliseconds, for snoozes that ended. */
  readonly now: number
}

export const PROJECT_COLORS = ['coral', 'blue', 'amber', 'teal', 'violet'] as const satisfies readonly ProjectColor[]

/** The threads of the session files, with what running threads report, and running threads pi has not written yet. */
export function mergeThreads(index: SessionIndex, live: ReadonlyMap<ThreadId, LiveSummary>): readonly ThreadRecord[] {
  const idByPath = new Map([...index.values()].map((info) => [info.path, info.id]))
  const indexed = [...index.values()].map((info): ThreadRecord => {
    const current = live.get(info.id)
    const parentId = (info.parentPath === null ? undefined : idByPath.get(info.parentPath)) ?? current?.parentId ?? null
    return {
      id: info.id,
      title: current?.title ?? info.title,
      cwd: info.cwd,
      updatedAt: Math.max(info.updatedAt, current?.updatedAt ?? 0),
      createdAt: info.createdAt,
      status: current?.status ?? info.status,
      parentId,
      // A fork of a child copies its link, which names the child's parent rather than the fork's.
      spawned: info.agent !== null && info.agent.parent === parentId,
    }
  })
  const unwritten = [...live]
    .filter(([id]) => !index.has(id))
    .map(
      ([id, summary]): ThreadRecord => ({
        id,
        ...summary,
        createdAt: summary.updatedAt,
        spawned: summary.parentId !== null,
      }),
    )
  return [...indexed, ...unwritten]
}

/**
 * The projects in the order they were added, each with its threads newest first and child threads after their parent;
 * settled threads and threads snoozed until later are left out and counted.
 */
export function buildSidebar(input: SidebarInput): Sidebar {
  const { threads, state, layouts, now } = input
  const visible = threads.filter((thread) => !hiddenBy(state, thread.id, now))
  const projectOfThread = (thread: ThreadRecord) => projectOf(thread.cwd, layouts.get(thread.cwd) ?? null)
  const summary = (thread: ThreadRecord) => summaryOf(thread, state, layouts)
  const known = new Set<string>(threads.map((thread) => thread.id))
  return {
    account: { name: input.account },
    pinned: state.pinned.flatMap((id) => {
      const thread = visible.find((candidate) => candidate.id === id)
      return thread === undefined
        ? []
        : [{ thread: summary(thread), color: colorOf(state.projects, projectOfThread(thread)) }]
    }),
    projects: state.projects
      .filter((path) => layouts.has(path))
      .map((path) => ({
        path,
        name: nameOf(path),
        color: colorOf(state.projects, path),
        branch: layouts.get(path)?.branch ?? null,
        threads: ordered(visible.filter((thread) => projectOfThread(thread) === path)).map(summary),
      })),
    snoozed: Object.entries(state.snoozed).filter(([id, until]) => until > now && known.has(id)).length,
    settled: Object.keys(state.settled).filter((id) => known.has(id)).length,
  }
}

/** The Snoozed page lists what comes back soonest first; the Settled page what was settled last first. */
export function buildShelf(shelf: ThreadShelf, input: Omit<SidebarInput, 'account'>): readonly ShelfItem[] {
  const { threads, state, layouts, now } = input
  const marks = shelf === 'snoozed' ? state.snoozed : state.settled
  const items = threads.flatMap((thread): ShelfItem[] => {
    const at = marks[thread.id]
    if (at === undefined || (shelf === 'snoozed' && at <= now)) return []
    const project = projectOf(thread.cwd, layouts.get(thread.cwd) ?? null)
    return [
      {
        thread: summaryOf(thread, state, layouts),
        projectName: nameOf(project),
        color: colorOf(state.projects, project),
        at,
      },
    ]
  })
  return items.toSorted((a, b) => (shelf === 'snoozed' ? a.at - b.at : b.at - a.at))
}

/** The project folder of a thread: its own folder, or for a worktree the same folder in the main work tree. */
export function projectOf(cwd: string, layout: Layout | null): string {
  if (layout === null || !layout.worktree) return cwd
  const inner = cwd.slice(layout.root.length).replace(/^\/+/, '')
  return inner === '' ? layout.main : `${layout.main}/${inner}`
}

/** Projects take the five colours in the order they were added; a folder not added yet gets the next one. */
export function colorOf(projects: readonly string[], path: string): ProjectColor {
  const index = projects.indexOf(path)
  const position = index === -1 ? projects.length : index
  return PROJECT_COLORS[position % PROJECT_COLORS.length] ?? 'coral'
}

export function nameOf(path: string): string {
  return (
    path
      .split('/')
      .filter((part) => part !== '')
      .at(-1) ?? path
  )
}

/** Whether a thread is off the project lists: settled, or snoozed until after `now`. */
export function hiddenBy(state: StateData, id: string, now: number): boolean {
  return state.settled[id] !== undefined || (state.snoozed[id] ?? 0) > now
}

/**
 * Newest first, with the child threads of each thread right after it, in the order they started, when the parent is in
 * the list.
 */
export function ordered(threads: readonly ThreadRecord[]): readonly ThreadRecord[] {
  const sorted = threads.toSorted((a, b) => b.updatedAt - a.updatedAt)
  const ids = new Set(sorted.map((thread) => thread.id))
  const walk = (thread: ThreadRecord): readonly ThreadRecord[] => [
    thread,
    ...sorted
      .filter((child) => child.parentId === thread.id)
      .toSorted((a, b) => a.createdAt - b.createdAt)
      .flatMap(walk),
  ]
  return sorted.filter((thread) => thread.parentId === null || !ids.has(thread.parentId)).flatMap(walk)
}

/** The ids of the child threads `parent` started, in the order they started; `deep` adds their children after them. */
export function childrenOf(threads: readonly ThreadRecord[], parent: ThreadId, deep: boolean): readonly ThreadId[] {
  const direct = threads
    .filter((thread) => thread.spawned && thread.parentId === parent)
    .toSorted((a, b) => a.createdAt - b.createdAt)
  return direct.flatMap((child) => [child.id, ...(deep ? childrenOf(threads, child.id, true) : [])])
}

export function summaryOf(
  thread: ThreadRecord,
  state: StateData,
  layouts: ReadonlyMap<string, Layout | null>,
): ThreadSummary {
  return {
    id: thread.id,
    title: thread.title,
    cwd: thread.cwd,
    updatedAt: thread.updatedAt,
    status: thread.status,
    parentId: thread.parentId,
    worktree: layouts.get(thread.cwd)?.worktree ?? false,
    pinned: state.pinned.includes(thread.id),
  }
}
