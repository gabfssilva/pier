import { applyPatch, type ThreadId, type ThreadShelf, type ThreadView } from '@pier/protocol'
import { Clock, Effect, Schedule, Stream } from 'effect'
import { Atom } from 'effect/reactivity'
import { connection } from './connection.ts'
import { HostClient } from './HostClient.ts'

/** A watched thread: its view once the host sent it, or the fact that the host doesn't know it. */
export type ThreadState =
  | { readonly _tag: 'Loading' }
  | { readonly _tag: 'Missing' }
  | { readonly _tag: 'Ready'; readonly view: ThreadView }

const reconnect = Schedule.spaced('1 second')

/**
 * Keeps an atom's data for a while after the last screen showing it closes, so going back to that screen shows it at
 * once. Not forever: a thread's streams keep the host polling git and watching its folder.
 */
export const keepRecent = Atom.setIdleTTL('2 minutes')

/** The projects and threads, kept current by the host; reconnects when the host comes back. */
export const sidebarAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchSidebar', undefined)))).pipe(
    Stream.retry(reconnect),
  ),
)

export const shelfAtom = Atom.family((shelf: ThreadShelf) =>
  HostClient.runtime.atom(
    Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchShelf', { shelf })))).pipe(
      Stream.retry(reconnect),
    ),
  ),
)

export const threadAtom = Atom.family((threadId: ThreadId) =>
  HostClient.runtime
    .atom(
      Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchThread', { threadId })))).pipe(
        Stream.scan((): ThreadView | null => null, applyPatch),
        Stream.filter((view): view is ThreadView => view !== null),
        Stream.map((view): ThreadState => ({ _tag: 'Ready', view })),
        Stream.catchTag('ThreadNotFound', () => Stream.succeed<ThreadState>({ _tag: 'Missing' })),
        Stream.retry(reconnect),
      ),
      { initialValue: { _tag: 'Loading' } },
    )
    .pipe(keepRecent),
)

export const changesAtom = Atom.family((threadId: ThreadId) =>
  HostClient.runtime
    .atom(
      Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchChanges', { threadId })))).pipe(
        Stream.retry(reconnect),
      ),
    )
    .pipe(keepRecent),
)

export const historyAtom = Atom.family((threadId: ThreadId) =>
  HostClient.runtime
    .atom(
      Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchHistory', { threadId })))).pipe(
        Stream.retry(reconnect),
      ),
    )
    .pipe(keepRecent),
)

/** The diff of one file of a thread, fetched again whenever the thread's changes move. */
export const diffAtom = Atom.family(({ threadId, path }: { readonly threadId: ThreadId; readonly path: string }) =>
  HostClient.runtime
    .atom((get) => {
      get(changesAtom(threadId))
      return HostClient.use((client) => client('GetDiff', { threadId, path }))
    })
    .pipe(keepRecent),
)

/** A folder as the New thread page shows it; the page asks again each time it opens, showing this meanwhile. */
export const folderAtom = Atom.family((path: string) =>
  HostClient.runtime.atom(HostClient.use((client) => client('GetFolder', { path }))).pipe(keepRecent),
)

/** The model settings, open for as long as the window: the thread, New thread and Settings pages all show them. */
export const modelSettingsAtom = HostClient.runtime
  .atom(
    Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchModelSettings', undefined)))).pipe(
      Stream.retry(reconnect),
    ),
  )
  .pipe(Atom.keepAlive)

/** What a new thread in `cwd` starts with; the New thread page asks again each time it opens, showing this meanwhile. */
export const composerDefaultsAtom = Atom.family((cwd: string) =>
  HostClient.runtime.atom(HostClient.use((client) => client('GetComposerDefaults', { cwd }))).pipe(keepRecent),
)

export const command = {
  startThread: HostClient.mutation('StartThread'),
  send: HostClient.mutation('Send'),
  stop: HostClient.mutation('Stop'),
  retry: HostClient.mutation('Retry'),
  openInTerminal: HostClient.mutation('OpenInTerminal'),
  takeOver: HostClient.mutation('TakeOver'),
  answerAsk: HostClient.mutation('AnswerAsk'),
  promoteQueued: HostClient.mutation('PromoteQueued'),
  removeQueued: HostClient.mutation('RemoveQueued'),
  setModel: HostClient.mutation('SetModel'),
  setPermission: HostClient.mutation('SetPermission'),
  setCodemode: HostClient.mutation('SetCodemode'),
  rename: HostClient.mutation('Rename'),
  fork: HostClient.mutation('Fork'),
  setPinned: HostClient.mutation('SetPinned'),
  snooze: HostClient.mutation('Snooze'),
  settle: HostClient.mutation('Settle'),
  restoreCheckpoint: HostClient.mutation('RestoreCheckpoint'),
  revertFile: HostClient.mutation('RevertFile'),
  stageFile: HostClient.mutation('StageFile'),
  commit: HostClient.mutation('Commit'),
  openPr: HostClient.mutation('OpenPr'),
  addProject: HostClient.mutation('AddProject'),
  setTrust: HostClient.mutation('SetTrust'),
  setDefaultModel: HostClient.mutation('SetDefaultModel'),
  setAutoRules: HostClient.mutation('SetAutoRules'),
  setModelInAuto: HostClient.mutation('SetModelInAuto'),
  signIn: HostClient.mutation('SignIn'),
} as const

/** Unix milliseconds, refreshed every 30 seconds for ages such as `12m`. */
export const nowAtom = Atom.make(Stream.tick('30 seconds').pipe(Stream.mapEffect(() => Clock.currentTimeMillis)))

/** Unix milliseconds every second, read only while a call runs so its time counts up. */
export const clockAtom = Atom.make(Stream.tick('1 second').pipe(Stream.mapEffect(() => Clock.currentTimeMillis)))

/** Whether the host answers its health check, asked every two seconds; true until it first fails to. */
export const hostUpAtom = Atom.make(
  Stream.tick('2 seconds').pipe(
    Stream.mapEffect(() =>
      Effect.tryPromise((signal) => fetch(new URL('/health', connection?.url ?? location.href), { signal })).pipe(
        Effect.timeout('1500 millis'),
        Effect.map((response) => response.ok),
        Effect.orElseSucceed(() => false),
      ),
    ),
    Stream.changes,
  ),
  { initialValue: true },
)

/** The last command that failed, shown where the user is working until the next command runs. */
export const failureAtom = Atom.make<string | null>(null).pipe(Atom.keepAlive)

/** The inspector beside a thread is open; ⌘J toggles it. */
export const inspectorOpenAtom = Atom.make(true).pipe(Atom.keepAlive)

/** The sidebar is shown; the collapse button in its top row hides it. */
export const sidebarOpenAtom = Atom.make(true).pipe(Atom.keepAlive)
