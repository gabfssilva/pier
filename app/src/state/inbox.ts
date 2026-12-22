import { useAtomSet } from '@effect/atom-react'
import type { InboxItem, InboxStatus, PermissionDecision, ProjectColor } from '@pier/protocol'
import { ThreadId } from '@pier/protocol'
import { Cause, Effect, Exit, Option, Schedule, Schema, Stream } from 'effect'
import type { Atom } from 'effect/reactivity'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import { failureAtom } from './atoms.ts'
import { HostClient } from './HostClient.ts'

/** Every Inbox item, newest first, kept current by the host; reconnects when the host comes back. */
export const inboxAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchInbox', undefined)))).pipe(
    Stream.retry(Schedule.spaced('1 second')),
  ),
)

export const inboxCommand = {
  markRead: HostClient.mutation('MarkInboxRead'),
  markAllRead: HostClient.mutation('MarkAllInboxRead'),
  seenThread: HostClient.mutation('SeenThread'),
  act: HostClient.mutation('InboxAct'),
} as const

/**
 * Runs a command of an area whose errors carry their own message, such as the Inbox's or the workflows'; a failure goes
 * to `failureAtom`, as other commands' do.
 */
export function useReportedCommand<Arg, A, E extends { readonly _tag: string; readonly message: string }>(
  fn: Atom.AtomResultFn<Arg, A, E | RpcClientError>,
): (arg: Arg) => Promise<Option.Option<A>> {
  const run = useAtomSet(fn, { mode: 'promiseExit' })
  const setFailure = useAtomSet(failureAtom)
  return async (arg) => {
    setFailure(null)
    const exit = await run(arg)
    if (Exit.isSuccess(exit)) return Option.some(exit.value)
    setFailure(
      Option.match(Cause.findErrorOption(exit.cause), {
        onNone: () => 'Something went wrong in pier.',
        onSome: (error) => (error._tag === 'RpcClientError' ? "Can't reach the host." : error.message),
      }),
    )
    return Option.none()
  }
}

export const INBOX_TABS = [
  { value: 'all', label: 'All' },
  { value: 'needs-you', label: 'Needs you' },
  { value: 'failed', label: 'Failed' },
  { value: 'done', label: 'Done' },
] as const

export type InboxTab = (typeof INBOX_TABS)[number]['value']

export const STATUS_BADGES = {
  'needs-you': { label: 'Needs you', className: 'pd-badge pd-badge-needs' },
  failed: { label: 'Failed', className: 'pd-badge pd-badge-failed' },
  missed: { label: 'Missed', className: 'pd-badge' },
  done: { label: 'Done', className: 'pd-badge pd-badge-done' },
} as const satisfies Record<InboxStatus, { readonly label: string; readonly className: string }>

export const ACTION_LABELS = {
  retry: 'Retry',
  'run-now': 'Run now',
  'review-changes': 'Review changes',
} as const satisfies Record<NonNullable<InboxItem['action']>, string>

export function inTab(item: InboxItem, tab: InboxTab): boolean {
  return tab === 'all' || item.status === tab
}

export function tabCount(items: readonly InboxItem[], tab: InboxTab): number {
  return items.filter((item) => inTab(item, tab)).length
}

export function unreadCount(items: readonly InboxItem[]): number {
  return items.filter((item) => !item.read).length
}

/** What the column beside an item names: the thread for an ask, the project otherwise. */
export function placeOf(item: InboxItem): { readonly name: string; readonly color: ProjectColor } | null {
  const color = item.project?.color ?? null
  if (item.thread !== null && (item.ask !== null || item.project === null)) {
    return color === null ? null : { name: item.thread.title, color }
  }
  return item.project === null ? null : { name: item.project.name, color: item.project.color }
}

/** A text cut at its backticks: what is between a pair is code. An unpaired backtick stays as text. */
export function codeSpans(text: string): readonly { readonly text: string; readonly code: boolean }[] {
  const parts = text.split('`')
  const paired =
    parts.length % 2 === 1 ? parts : [...parts.slice(0, -2), `${parts.at(-2) ?? ''}\`${parts.at(-1) ?? ''}`]
  return paired.flatMap((part, index) => (part === '' ? [] : [{ text: part, code: index % 2 === 1 }]))
}

/** The line under an approval: its first command or file, and how many more it covers. */
export function subjectsLine(subjects: readonly string[]): { readonly first: string; readonly more: number } | null {
  const first = subjects[0]
  return first === undefined ? null : { first, more: subjects.length - 1 }
}

/** How the user answered an ask from the Inbox: an approval's decision, a question's answer, or Cancel. */
export type Outcome = PermissionDecision | 'answered' | 'cancelled'

/** An ask answered here; its row stays a moment to show how, then folds away. */
export type Answered = { readonly item: InboxItem; readonly outcome: Outcome; readonly at: number }

export const OUTCOME_BADGES = {
  once: 'Allowed',
  thread: 'Allowed',
  denied: 'Denied',
  answered: 'Answered',
  cancelled: 'Cancelled',
} as const satisfies Record<Outcome, string>

export const OUTCOME_LINES = {
  once: 'Allowed once',
  thread: 'Allowed for this thread',
  denied: 'Denied',
  answered: 'Answered',
  cancelled: 'Cancelled',
} as const satisfies Record<Outcome, string>

/**
 * The rows, newest first: the host's items, with the asks answered here kept where they were until their row folds. An
 * answered row that folded stays hidden even if the host still lists it for a moment. Items of the same moment, such as
 * two calls pi asked about at once, keep one order by id, so a row doesn't jump when its item leaves the host's list.
 */
export function withAnswered(
  items: readonly InboxItem[],
  answered: ReadonlyMap<string, Answered>,
  folded: ReadonlySet<string>,
): readonly InboxItem[] {
  const present = new Set(items.map((item) => item.id))
  const kept = [...answered.values()]
    .filter(({ item }) => !present.has(item.id) && !folded.has(item.id))
    .map(({ item }) => item)
  return [...items.filter((item) => !(answered.has(item.id) && folded.has(item.id))), ...kept].sort(
    (a, b) => b.at - a.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

/** What a native notification of an item says, and the buttons it offers. */
export type Notice = {
  readonly id: string
  readonly title: string
  readonly body: string
  readonly actions: readonly { readonly id: NoticeAction; readonly label: string }[]
}

export const NoticeAction = Schema.Literals(['allow-once', 'open', 'retry', 'run-now', 'review-changes'])
export type NoticeAction = typeof NoticeAction.Type

/** What the desktop shell reports when the user clicks a notification (`open`) or one of its buttons. */
export const NoticeReply = Schema.Struct({ id: Schema.String, action: NoticeAction })
export type NoticeReply = typeof NoticeReply.Type

export const NOTICE_LABELS = {
  'allow-once': 'Allow once',
  open: 'Open',
  ...ACTION_LABELS,
} as const satisfies Record<NoticeAction, string>

export function noticeOf(item: InboxItem): Notice {
  const ask = item.ask
  const actions: readonly NoticeAction[] = [
    ...(ask?._tag === 'Permission' ? ['allow-once' as const] : item.action === null ? [] : [item.action]),
    'open',
  ]
  return {
    id: item.id,
    title: ask?._tag === 'Permission' ? 'Approval needed' : item.title,
    body: item.woke
      ? 'Woke from snooze'
      : ask?._tag === 'Permission'
        ? (ask.subjects[0] ?? '')
        : (item.detail?.replaceAll('`', '') ?? ''),
    actions: actions.map((id) => ({ id, label: NOTICE_LABELS[id] })),
  }
}

/** An item as notified: an item that comes back with a new time, such as a thread's next finished run, is news again. */
export function noticeKey(item: InboxItem): string {
  return `${item.id}@${item.at}`
}

/**
 * The notices the notifier counts as given after `items` arrive: all of the first list, since it was there before the
 * app opened, and after that the unread items. A read item isn't given, so one that comes back unread is news then.
 */
export function knownAfter(known: ReadonlySet<string> | null, items: readonly InboxItem[]): ReadonlySet<string> {
  const given = known === null ? items : items.filter((item) => !item.read)
  return new Set([...(known ?? []), ...given.map(noticeKey)])
}

/** Items to tell the user about: unread ones not told before that don't belong to the thread in view. */
export function freshItems(
  items: readonly InboxItem[],
  known: ReadonlySet<string>,
  viewing: string | null,
): readonly InboxItem[] {
  return items.filter(
    (item) => !item.read && !known.has(noticeKey(item)) && (viewing === null || item.thread?.id !== viewing),
  )
}

/** The thread a route shows, from `/thread/<id>`; null on any other page. */
export function threadOfPath(pathname: string): ThreadId | null {
  const match = /^\/thread\/([^/]+)$/.exec(pathname)?.[1]
  return match === undefined ? null : Option.getOrNull(Schema.decodeUnknownOption(ThreadId)(decodeURIComponent(match)))
}
