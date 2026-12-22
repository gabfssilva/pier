import type { InboxAction, InboxEntry, InboxItem } from '@pier/protocol'
import { InboxEntry as InboxEntrySchema, InboxError, ThreadId } from '@pier/protocol'
import { Clock, Context, Effect, FileSystem, Layer, Option, Path, Ref, Schema, Stream, SubscriptionRef } from 'effect'
import { Git } from '../Git.ts'
import { HostPaths } from '../HostPaths.ts'
import { ORIGIN_ENTRY, OriginData } from '../pi/pier.ts'
import { Sessions } from '../Sessions.ts'
import { PierState } from '../State.ts'
import { mergeThreads } from '../sidebar.ts'
import { Threads } from '../Threads.ts'
import type { LiveThread } from '../thread/live.ts'
import { titleOf } from '../thread/live.ts'
import type { PendingAsk, Stored } from './items.ts'
import { askId, buildItems, itemId, liveReads, prune, runEntry, THREADS_SOURCE, wokeEntry, wokeKey } from './items.ts'

/** What Retry and Run now do for the items of one source; `key` is the key the source published the item under. */
export type InboxHandler = (key: string, action: InboxAction) => Effect.Effect<void, InboxError>

/**
 * The Inbox: items other host services publish (a failed workflow run, a missed schedule), and items it derives from
 * threads itself (asks, the end of a run, the end of a snooze). Items and what the user read are kept in
 * `inbox.json` in pier's folder.
 */
export class Inbox extends Context.Service<
  Inbox,
  {
    /**
     * Adds the item `source` publishes under `entry.key`, or replaces it. A replaced item stays read unless `at`
     * changed. `source` names the publisher, such as `workflows`; `threads` is the Inbox's own.
     */
    publish(source: string, entry: InboxEntry): Effect.Effect<void>
    /** Removes the item `source` published under `key`, if there is one. */
    withdraw(source: string, key: string): Effect.Effect<void>
    /** Sets what Retry and Run now do for the items of `source`; a source calls it once, while its layer builds. */
    handle(source: string, handler: InboxHandler): Effect.Effect<void>
    /** Every item, newest first, then every change to them. */
    readonly items: Stream.Stream<readonly InboxItem[]>
    markRead(ids: readonly string[]): Effect.Effect<void, InboxError>
    readonly markAllRead: Effect.Effect<void, InboxError>
    /** The user opened the thread: its items are read and its reminder that it woke from snooze is done. */
    seenThread(threadId: ThreadId): Effect.Effect<void, InboxError>
    act(id: string, action: InboxAction): Effect.Effect<void, InboxError>
  }
>()('pier/Inbox') {
  static readonly layer = Layer.effect(
    Inbox,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { home } = yield* HostPaths
      const threads = yield* Threads
      const sessions = yield* Sessions
      const state = yield* PierState
      const git = yield* Git
      const file = path.join(home, 'inbox.json')

      const text = yield* fs.readFileString(file).pipe(Effect.option)
      const loaded = Option.flatMap(text, decodeFile)
      if (Option.isSome(text) && Option.isNone(loaded)) {
        yield* Effect.logWarning(`${file} is not a valid pier inbox; starting from an empty one`)
      }
      const initial = Option.getOrElse(loaded, () => ({ items: [], read: [] }))
      const data = yield* SubscriptionRef.make<Data>({
        stored: new Map(initial.items.map((stored) => [itemId(stored.source, stored.entry.key), stored])),
        read: new Set(initial.read),
      })
      const asks = yield* SubscriptionRef.make<ReadonlyMap<ThreadId, readonly PendingAsk[]>>(new Map())
      const handlers = yield* Ref.make<ReadonlyMap<string, InboxHandler>>(new Map())
      const trackers = yield* Ref.make<ReadonlyMap<ThreadId, Tracker>>(new Map())
      const quiet = yield* Ref.make<ReadonlyMap<ThreadId, boolean>>(new Map())

      const update = (f: (current: Data, askIds: readonly string[]) => Data) =>
        Effect.gen(function* () {
          const pending = [...(yield* SubscriptionRef.get(asks)).values()].flat()
          const askIds = pending.map((ask) => askId(ask.threadId, ask.ask.id))
          const now = yield* Clock.currentTimeMillis
          yield* SubscriptionRef.modifyEffect(data, (current) => {
            const changed = f(current, askIds)
            if (changed === current) return Effect.succeed([undefined, current] as const)
            const kept = prune([...changed.stored.values()], changed.read, now, KEEP_READ_MS, LIMIT)
            const stored = new Map(kept.map((item) => [itemId(item.source, item.entry.key), item]))
            const next: Data = { stored, read: liveReads(changed.read, [...stored.keys(), ...askIds]) }
            const encoded = encodeFile({ items: kept, read: [...next.read] })
            return fs.makeDirectory(home, { recursive: true }).pipe(
              Effect.andThen(fs.writeFileString(`${file}.tmp`, `${encoded}\n`)),
              Effect.andThen(fs.rename(`${file}.tmp`, file)),
              Effect.mapError((cause) => new InboxError({ message: `Could not write ${file}: ${cause.message}` })),
              Effect.as([undefined, next] as const),
            )
          })
        })

      const put = (item: Stored) =>
        update((current) => {
          const id = itemId(item.source, item.entry.key)
          const previous = current.stored.get(id)
          if (previous !== undefined && sameJson(previous, item)) return current
          const stillRead = previous !== undefined && previous.entry.at === item.entry.at
          return {
            stored: new Map([...current.stored, [id, item]]),
            read: stillRead ? current.read : without(current.read, [id]),
          }
        }).pipe(Effect.catchTag('InboxError', (error) => Effect.logWarning(error.message)))

      const withdraw = (source: string, key: string) =>
        update((current) => {
          const id = itemId(source, key)
          return current.stored.has(id)
            ? { ...current, stored: new Map([...current.stored].filter(([other]) => other !== id)) }
            : current
        }).pipe(Effect.catchTag('InboxError', (error) => Effect.logWarning(error.message)))

      const markRead = (ids: readonly string[]) =>
        update((current) =>
          ids.every((id) => current.read.has(id)) ? current : { ...current, read: new Set([...current.read, ...ids]) },
        )

      const records = Effect.gen(function* () {
        const index = yield* Stream.runHead(sessions.index)
        const live = yield* Stream.runHead(threads.live)
        return mergeThreads(
          Option.getOrElse(index, () => new Map()),
          Option.getOrElse(live, () => new Map()),
        )
      })

      /** Runs of threads that workflows or other threads start report through their starter, not here. */
      const isQuiet = Effect.fnUntraced(function* (threadId: ThreadId) {
        const cached = (yield* Ref.get(quiet)).get(threadId)
        if (cached !== undefined) return cached
        const info = yield* sessions.find(threadId).pipe(Effect.option)
        if (Option.isNone(info)) return false
        const session = yield* sessions.read(info.value.path).pipe(Effect.option)
        const origin = Option.match(session, {
          onNone: () => 'otherwise',
          onSome: ({ entries }) =>
            entries
              .flatMap((entry) =>
                entry.type === 'custom' && entry.customType === ORIGIN_ENTRY
                  ? Option.toArray(decodeOrigin(entry.data))
                  : [],
              )
              .at(-1)?.origin ?? 'otherwise',
        })
        const result = origin !== 'otherwise'
        yield* Ref.update(quiet, (map) => new Map([...map, [threadId, result]]))
        return result
      })

      const onThread = Effect.fnUntraced(function* (thread: LiveThread) {
        const now = yield* Clock.currentTimeMillis
        yield* SubscriptionRef.update(asks, (map) => {
          const before = map.get(thread.id) ?? []
          const next = thread.asks.map(
            (ask) =>
              before.find((pending) => pending.ask.id === ask.id) ?? { threadId: thread.id, ask, at: now, woke: false },
          )
          if (next.length === before.length && next.every((pending, index) => pending === before[index])) return map
          const rest = [...map].filter(([id]) => id !== thread.id)
          return new Map(next.length === 0 ? rest : [...rest, [thread.id, next]])
        })

        const last = thread.turns.at(-1)
        const tracker = (yield* Ref.get(trackers)).get(thread.id)
        const track = (next: Tracker) => Ref.update(trackers, (map) => new Map([...map, [thread.id, next]]))
        if (thread.running) return yield* track({ turn: last?.id ?? null, running: true })
        if (tracker === undefined || last === undefined) return
        if (tracker.running) yield* track({ turn: last.id, running: false })
        else if (tracker.turn !== last.id) return
        if (yield* isQuiet(thread.id)) return
        const entry = runEntry(thread.id, titleOf(thread.name, thread.turns), last, thread.agent !== null)
        if (entry !== null) yield* put({ source: THREADS_SOURCE, entry, woke: false })
      })

      /**
       * Snoozes that ended: the thread's asks say it woke and are unread again, or else a reminder does, and the snooze
       * is cleared.
       */
      const wake = Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis
        const due = Object.entries((yield* state.get).snoozed).filter(([, until]) => until <= now)
        if (due.length === 0) return
        const known = yield* records
        yield* Effect.forEach(
          due,
          ([id, until]) =>
            Effect.gen(function* () {
              const threadId = ThreadId.make(id)
              const pending = (yield* SubscriptionRef.get(asks)).get(threadId) ?? []
              const record = known.find((candidate) => candidate.id === threadId)
              if (pending.length > 0) {
                const woke = pending.map((ask) => ({ ...ask, woke: true, at: Math.max(ask.at, until) }))
                yield* SubscriptionRef.update(asks, (map) => new Map([...map, [threadId, woke]]))
                const ids = woke.map((ask) => askId(threadId, ask.ask.id))
                yield* update((current) =>
                  ids.some((askItem) => current.read.has(askItem))
                    ? { ...current, read: without(current.read, ids) }
                    : current,
                ).pipe(Effect.catchTag('InboxError', (error) => Effect.logWarning(error.message)))
              } else if (record !== undefined) {
                yield* put({ source: THREADS_SOURCE, entry: wokeEntry(threadId, record.title, until), woke: true })
              }
              yield* state.snooze(id, null)
            }),
          { discard: true },
        )
      }).pipe(Effect.catchCause((cause) => Effect.logWarning('Could not wake snoozed threads', cause)))

      const retry = (threadId: ThreadId) =>
        threads
          .retry(threadId, null)
          .pipe(
            Effect.mapError((error) =>
              error._tag === 'PiError'
                ? new InboxError({ message: error.message })
                : new InboxError({ message: 'The thread is gone.' }),
            ),
          )

      const act = Effect.fn('Inbox.act')(function* (id: string, action: InboxAction) {
        const item = (yield* SubscriptionRef.get(data)).stored.get(id)
        if (item === undefined) return yield* new InboxError({ message: 'This item is no longer in the Inbox.' })
        yield* markRead([id])
        if (item.source === THREADS_SOURCE) {
          const threadId = item.entry.threadId
          if (action !== 'retry' || threadId === null) {
            return yield* new InboxError({ message: 'This item has no such action.' })
          }
          yield* retry(threadId)
          return yield* withdraw(THREADS_SOURCE, item.entry.key)
        }
        const handler = (yield* Ref.get(handlers)).get(item.source)
        if (handler === undefined) return yield* new InboxError({ message: `Nothing runs ${item.source} items.` })
        yield* handler(item.entry.key, action)
      })

      const items = Stream.zipLatestAll(
        SubscriptionRef.changes(data),
        SubscriptionRef.changes(asks),
        state.changes,
        sessions.index,
        threads.live,
      ).pipe(
        Stream.debounce('50 millis'),
        Stream.mapEffect(([current, pending, pier, index, live]) =>
          Effect.gen(function* () {
            const known = new Map(mergeThreads(index, live).map((record) => [record.id, record]))
            const referenced = [
              ...[...current.stored.values()].flatMap(({ entry }) => (entry.threadId === null ? [] : [entry.threadId])),
              ...pending.keys(),
            ]
            const folders = new Set(
              referenced.flatMap((id) => Option.toArray(Option.fromNullishOr(known.get(id)?.cwd))),
            )
            const layouts = yield* Effect.forEach(
              folders,
              (cwd) => Effect.map(git.layout(cwd), (layout) => [cwd, layout] as const),
              {
                concurrency: 8,
              },
            )
            return buildItems([...current.stored.values()], [...pending.values()].flat(), {
              threads: known,
              layouts: new Map(layouts),
              state: pier,
              read: current.read,
              now: yield* Clock.currentTimeMillis,
            })
          }),
        ),
        Stream.changesWith(sameJson),
      )

      yield* threads.live.pipe(
        Stream.map((live) => [...live.keys()]),
        Stream.changesWith(sameJson),
        Stream.switchMap((ids) =>
          Stream.mergeAll(
            ids.map((id) => threads.thread(id).pipe(Stream.catchCause(() => Stream.empty))),
            { concurrency: 'unbounded' },
          ),
        ),
        Stream.runForEach(onThread),
        Effect.catchCause((cause) => Effect.logWarning('Stopped watching threads for the Inbox', cause)),
        Effect.forkScoped,
      )

      yield* Stream.merge(state.changes, Stream.tick('15 seconds')).pipe(
        Stream.runForEach(() => wake),
        Effect.forkScoped,
      )

      return Inbox.of({
        publish: (source, entry) => put({ source, entry, woke: false }),
        withdraw,
        handle: (source, handler) => Ref.update(handlers, (map) => new Map([...map, [source, handler]])),
        items,
        markRead,
        markAllRead: update((current, askIds) => ({
          ...current,
          read: new Set([...current.read, ...current.stored.keys(), ...askIds]),
        })),
        seenThread: (threadId) =>
          update((current, askIds) => {
            const own = [...current.stored].filter(([, item]) => item.entry.threadId === threadId).map(([id]) => id)
            const woke = itemId(THREADS_SOURCE, wokeKey(threadId))
            const asked = askIds.filter((id) => id.startsWith(itemId(THREADS_SOURCE, `ask:${threadId}:`)))
            const read = new Set([...current.read, ...own, ...asked])
            const stored = new Map([...current.stored].filter(([id]) => id !== woke))
            return own.every((id) => current.read.has(id)) &&
              asked.every((id) => current.read.has(id)) &&
              !current.stored.has(woke)
              ? current
              : { stored, read }
          }),
        act,
      })
    }),
  )
}

type Data = {
  /** Published items by id. */
  readonly stored: ReadonlyMap<string, Stored>
  readonly read: ReadonlySet<string>
}

/** The run a thread is in, or the last one it ended, whose item follows the turn until the next run starts. */
type Tracker = { readonly turn: string | null; readonly running: boolean }

/** Read items are kept for two weeks; the file holds at most this many items. */
const KEEP_READ_MS = 14 * 24 * 3_600_000
const LIMIT = 200

const InboxFile = Schema.Struct({
  items: Schema.Array(Schema.Struct({ source: Schema.String, entry: InboxEntrySchema, woke: Schema.Boolean })),
  read: Schema.Array(Schema.String),
})

const decodeFile = Schema.decodeUnknownOption(Schema.fromJsonString(InboxFile))
const encodeFile = (value: typeof InboxFile.Type) => JSON.stringify(value, null, 2)
const decodeOrigin = Schema.decodeUnknownOption(OriginData)

function without(set: ReadonlySet<string>, ids: readonly string[]): ReadonlySet<string> {
  return new Set([...set].filter((id) => !ids.includes(id)))
}

function sameJson<A>(a: A, b: A): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
