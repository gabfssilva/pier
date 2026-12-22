import type { ThreadStatus } from '@pier/protocol'
import { PiError, ThreadId, ThreadNotFound } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Stream, SubscriptionRef } from 'effect'
import type { AgentLink } from './agents/link.ts'
import { HostPaths } from './HostPaths.ts'
import type { SessionFile } from './pi/session.ts'
import { parseSession } from './pi/session.ts'
import { fromHistory, statusOf, titleOf } from './thread/live.ts'

/** What the host knows about a pi session file without running pi. */
export type SessionInfo = {
  readonly id: ThreadId
  readonly path: string
  readonly cwd: string
  readonly title: string
  readonly status: ThreadStatus
  /** Unix milliseconds of the last write. */
  readonly updatedAt: number
  /** Unix milliseconds the session started. */
  readonly createdAt: number
  /** The session file this one was forked from. */
  readonly parentPath: string | null
  /** The entry ids of the prompts on the session's path, in order. */
  readonly promptIds: readonly string[]
  /** Set for a child thread: the parent that started it and the agent it runs. */
  readonly agent: AgentLink | null
}

export type SessionIndex = ReadonlyMap<ThreadId, SessionInfo>

/** pi's session files, indexed and kept current as pi writes them. */
export class Sessions extends Context.Service<
  Sessions,
  {
    /** The current index, then every change to it. */
    readonly index: Stream.Stream<SessionIndex>
    find(id: ThreadId): Effect.Effect<SessionInfo, ThreadNotFound>
    read(path: string): Effect.Effect<SessionFile, PiError>
    readonly refresh: Effect.Effect<void>
  }
>()('pier/Sessions') {
  static readonly layer = Layer.effect(
    Sessions,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const root = (yield* HostPaths).sessionsDir
      const index = yield* SubscriptionRef.make<SessionIndex>(new Map())
      const cache = new Map<string, { readonly stamp: string; readonly info: SessionInfo | null }>()

      const read = Effect.fn('Sessions.read')(function* (file: string) {
        const text = yield* fs
          .readFileString(file)
          .pipe(Effect.mapError((cause) => new PiError({ message: `Could not read ${file}: ${cause.message}` })))
        const session = parseSession(text)
        if (session === null) return yield* new PiError({ message: `${file} is not a pi session` })
        return session
      })

      const describe = Effect.fnUntraced(function* (file: string) {
        const stat = yield* fs.stat(file)
        const updatedAt = Option.getOrElse(
          Option.map(stat.mtime, (date) => date.getTime()),
          () => 0,
        )
        const stamp = `${updatedAt}:${stat.size}`
        const cached = cache.get(file)
        if (cached?.stamp === stamp) return cached.info
        const session = yield* read(file).pipe(Effect.option)
        const info = Option.match(session, {
          onNone: () => null,
          onSome: (parsed): SessionInfo => {
            const { header } = parsed
            const id = ThreadId.make(header.id)
            const thread = fromHistory(id, header.cwd, parsed)
            const createdAt = Date.parse(header.timestamp)
            return {
              id,
              path: file,
              cwd: header.cwd,
              title: titleOf(thread.name, thread.turns),
              status: statusOf(thread),
              updatedAt,
              createdAt: Number.isNaN(createdAt) ? updatedAt : createdAt,
              parentPath: header.parentSession ?? null,
              promptIds: thread.turns.flatMap((turn) => (turn.entryId === null ? [] : [turn.entryId])),
              agent: thread.agent,
            }
          },
        })
        cache.set(file, { stamp, info })
        return info
      })

      const refresh = Effect.gen(function* () {
        // pi nests files by project folder, but writes them flat when PI_CODING_AGENT_SESSION_DIR is set.
        const files = (yield* fs.readDirectory(root, { recursive: true }))
          .filter((name) => name.endsWith('.jsonl'))
          .map((name) => path.join(root, name))
        const infos = yield* Effect.forEach(files, (file) => describe(file).pipe(Effect.orElseSucceed(() => null)), {
          concurrency: 8,
        })
        yield* SubscriptionRef.set(
          index,
          new Map(infos.flatMap((info) => (info === null ? [] : [[info.id, info] as const]))),
        )
      }).pipe(Effect.catchCause((cause) => Effect.logWarning('Could not index pi sessions', cause)))

      yield* fs.makeDirectory(root, { recursive: true }).pipe(Effect.ignore)
      yield* refresh
      yield* fs.watch(root, { recursive: true }).pipe(
        Stream.debounce('250 millis'),
        Stream.runForEach(() => refresh),
        Effect.catchCause((cause) => Effect.logWarning('Stopped watching pi sessions', cause)),
        Effect.forkScoped,
      )

      const find = Effect.fn('Sessions.find')(function* (id: ThreadId) {
        const info = (yield* SubscriptionRef.get(index)).get(id)
        if (info === undefined) return yield* new ThreadNotFound({ threadId: id })
        return info
      })

      return Sessions.of({ index: SubscriptionRef.changes(index), find, read, refresh })
    }),
  )
}
