import type { Ask, InboxEntry, InboxItem, ThreadId, Turn } from '@pier/protocol'
import type { Layout } from '../Git.ts'
import type { StateData } from '../State.ts'
import type { ThreadRecord } from '../sidebar.ts'
import { colorOf, nameOf, projectOf } from '../sidebar.ts'

/** An item a source published, as the Inbox keeps it. */
export type Stored = {
  readonly source: string
  readonly entry: InboxEntry
  /** Published when the thread's snooze ended. */
  readonly woke: boolean
}

/** An ask a running thread waits on, with when the Inbox first saw it. */
export type PendingAsk = {
  readonly threadId: ThreadId
  readonly ask: Ask
  readonly at: number
  readonly woke: boolean
}

/** What turning stored items and asks into Inbox items needs from the rest of the host. */
export type ItemContext = {
  readonly threads: ReadonlyMap<ThreadId, ThreadRecord>
  /** The layout of each thread folder; null outside git. */
  readonly layouts: ReadonlyMap<string, Layout | null>
  readonly state: StateData
  readonly read: ReadonlySet<string>
  readonly now: number
}

/** The source of the items the Inbox derives from threads. */
export const THREADS_SOURCE = 'threads'

export function itemId(source: string, key: string): string {
  return `${source}:${key}`
}

export function askId(threadId: ThreadId, ask: string): string {
  return itemId(THREADS_SOURCE, `ask:${threadId}:${ask}`)
}

export function runKey(threadId: ThreadId): string {
  return `run:${threadId}`
}

export function wokeKey(threadId: ThreadId): string {
  return `woke:${threadId}`
}

/**
 * The Inbox items, newest first. An item of a thread snoozed until after `now` waits for the snooze to end; an item
 * naming a thread the host no longer knows loses that thread but stays.
 */
export function buildItems(
  stored: readonly Stored[],
  asks: readonly PendingAsk[],
  context: ItemContext,
): readonly InboxItem[] {
  const { threads, layouts, state, read, now } = context

  function waiting(threadId: ThreadId | null): boolean {
    return threadId !== null && (state.snoozed[threadId] ?? 0) > now
  }

  function placeOf(threadId: ThreadId | null, folder: string | null): Pick<InboxItem, 'project' | 'thread'> {
    const record = threadId === null ? undefined : threads.get(threadId)
    const layout = record === undefined ? null : (layouts.get(record.cwd) ?? null)
    const path = folder ?? (record === undefined ? null : projectOf(record.cwd, layout))
    return {
      project: path === null ? null : { path, name: nameOf(path), color: colorOf(state.projects, path) },
      thread: record === undefined ? null : { id: record.id, title: record.title, branch: layout?.branch ?? null },
    }
  }

  const published = stored
    .filter(({ entry }) => !waiting(entry.threadId))
    .map(({ source, entry, woke }): InboxItem => {
      const id = itemId(source, entry.key)
      return {
        id,
        status: entry.status,
        title: entry.title,
        detail: entry.detail,
        woke,
        ...placeOf(entry.threadId, entry.project),
        action: entry.action,
        ask: null,
        at: entry.at,
        read: read.has(id),
      }
    })
  const asked = asks
    .filter((pending) => !waiting(pending.threadId))
    .map((pending): InboxItem => {
      const id = askId(pending.threadId, pending.ask.id)
      return {
        id,
        status: 'needs-you',
        title: askTitle(pending.ask),
        detail: askDetail(pending.ask),
        woke: pending.woke,
        ...placeOf(pending.threadId, null),
        action: null,
        ask: pending.ask,
        at: pending.at,
        read: read.has(id),
      }
    })
  return [...asked, ...published].toSorted((a, b) => b.at - a.at)
}

/**
 * The item a run of a thread leaves once it ends: done, with the files it changed, or failed, with pi's error. A run
 * the user stopped leaves nothing, and so does a child thread's, which reaches the user through its parent's run.
 */
export function runEntry(threadId: ThreadId, title: string, turn: Turn, child = false): InboxEntry | null {
  if (child) return null
  const base = { key: runKey(threadId), project: null, threadId, at: turn.startedAt + (turn.durationMs ?? 0) }
  switch (turn.status) {
    case 'working':
    case 'aborted':
      return null
    case 'failed':
    case 'exited':
      return {
        ...base,
        status: 'failed',
        title: `${title} failed`,
        detail: turn.error === null ? null : firstLine(turn.error),
        action: 'retry',
      }
    case 'done': {
      const files = turn.steps.reduce((count, step) => (step._tag === 'Checkpoint' ? count + step.files : count), 0)
      return {
        ...base,
        status: 'done',
        title: `${title} finished`,
        detail: files > 0 ? `${files} ${files === 1 ? 'file' : 'files'} changed` : firstLine(turn.answer),
        action: files > 0 ? 'review-changes' : null,
      }
    }
  }
}

/** The reminder a thread leaves when its snooze ends and nothing else of it waits in the Inbox. */
export function wokeEntry(threadId: ThreadId, title: string, at: number): InboxEntry {
  return { key: wokeKey(threadId), status: 'needs-you', title, detail: null, project: null, threadId, action: null, at }
}

/** `a`, `a or b`, `a, b, or c`. */
export function joinChoices(options: readonly string[]): string {
  if (options.length <= 2) return options.join(' or ')
  return `${options.slice(0, -1).join(', ')}, or ${options.at(-1) ?? ''}`
}

/** Read ids that still name an item; ids of answered asks and pruned items are dropped. */
export function liveReads(read: ReadonlySet<string>, ids: Iterable<string>): ReadonlySet<string> {
  const present = new Set(ids)
  return new Set([...read].filter((id) => present.has(id)))
}

/**
 * The stored items worth keeping: everything unread, and what was read within `keepMs`, at most `limit` items with
 * the newest first.
 */
export function prune(
  stored: readonly Stored[],
  read: ReadonlySet<string>,
  now: number,
  keepMs: number,
  limit: number,
): readonly Stored[] {
  return stored
    .filter(({ source, entry }) => !read.has(itemId(source, entry.key)) || now - entry.at < keepMs)
    .toSorted((a, b) => b.entry.at - a.entry.at)
    .slice(0, limit)
}

function askTitle(ask: Ask): string {
  return ask.title.trim() === '' ? 'pi asks' : ask.title
}

function askDetail(ask: Ask): string | null {
  switch (ask._tag) {
    case 'Permission':
      return null
    case 'Dialog':
      return ask.message ?? (ask.options.length > 0 ? joinChoices(ask.options) : ask.placeholder)
  }
}

function firstLine(text: string): string | null {
  const line = text
    .split('\n')
    .map((candidate) => candidate.trim())
    .find((candidate) => candidate !== '')
  return line === undefined ? null : line.length > 120 ? `${line.slice(0, 119)}…` : line
}
