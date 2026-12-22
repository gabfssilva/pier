import type { SearchMatch, SearchResults, ThreadHit, ThreadId } from '@pier/protocol'
import { Clock, Context, Effect, Layer, Option, Ref, Stream } from 'effect'
import { Git } from '../Git.ts'
import type { SessionIndex } from '../Sessions.ts'
import { Sessions } from '../Sessions.ts'
import { PierState } from '../State.ts'
import type { ThreadRecord } from '../sidebar.ts'
import { colorOf, mergeThreads, projectOf } from '../sidebar.ts'
import { Threads } from '../Threads.ts'
import { fromHistory } from '../thread/live.ts'
import type { Segment } from './match.ts'
import { contentMatch, segmentsOf, termsOf, titleRank } from './match.ts'

/** Search over every thread pi has a session file for, by title and by what was said in it. */
export class Search extends Context.Service<
  Search,
  {
    search(query: string): Effect.Effect<SearchResults>
  }
>()('pier/Search') {
  static readonly layer = Layer.effect(
    Search,
    Effect.gen(function* () {
      const sessions = yield* Sessions
      const threads = yield* Threads
      const state = yield* PierState
      const git = yield* Git
      const docs = yield* Ref.make<ReadonlyMap<ThreadId, Doc>>(new Map())

      /** Reads the session files that changed since they were last read; the rest keep what was read. */
      const index = Effect.fnUntraced(function* (sessionIndex: SessionIndex) {
        const before = yield* Ref.get(docs)
        const read = yield* Effect.forEach(
          sessionIndex.values(),
          (info) => {
            const known = before.get(info.id)
            if (known !== undefined && known.stamp === info.updatedAt) return Effect.succeed([info.id, known] as const)
            return sessions.read(info.path).pipe(
              Effect.map((session) => {
                const turns = fromHistory(info.id, info.cwd, session).turns
                return [info.id, { stamp: info.updatedAt, segments: segmentsOf(turns) }] as const
              }),
              Effect.orElseSucceed(() => [info.id, { stamp: info.updatedAt, segments: [] }] as const),
            )
          },
          { concurrency: 8 },
        )
        yield* Ref.set(docs, new Map(read))
      })

      yield* sessions.index.pipe(
        Stream.runForEach(index),
        Effect.catchCause((cause) => Effect.logWarning('Stopped indexing threads for search', cause)),
        Effect.forkScoped,
      )

      const search = Effect.fn('Search.search')(function* (query: string) {
        const sessionIndex = Option.getOrElse(yield* Stream.runHead(sessions.index), () => new Map())
        const live = Option.getOrElse(yield* Stream.runHead(threads.live), () => new Map())
        const records = mergeThreads(sessionIndex, live).toSorted((a, b) => b.updatedAt - a.updatedAt)
        const pier = yield* state.get
        const now = yield* Clock.currentTimeMillis
        const known = yield* Ref.get(docs)
        const terms = termsOf(query)

        const hit = (record: ThreadRecord, match: SearchMatch) =>
          Effect.map(
            git.layout(record.cwd),
            (layout): ThreadHit => ({
              id: record.id,
              title: record.title,
              color: colorOf(pier.projects, projectOf(record.cwd, layout)),
              status: record.status,
              shelf:
                pier.settled[record.id] !== undefined
                  ? 'settled'
                  : (pier.snoozed[record.id] ?? 0) > now
                    ? 'snoozed'
                    : null,
              match,
            }),
          )

        if (terms.length === 0) {
          const recent = records.filter((record) => pier.settled[record.id] === undefined).slice(0, RECENT)
          return {
            threads: yield* Effect.forEach(recent, (record) => hit(record, { _tag: 'Recent' })),
            messages: [],
          }
        }

        const titled = records
          .flatMap((record) => {
            const rank = titleRank(record.title, terms)
            return rank === null ? [] : [{ record, rank }]
          })
          .toSorted((a, b) => a.rank - b.rank)
          .map(({ record }) => record)
        const said = records.flatMap((record) => {
          const match = contentMatch(known.get(record.id)?.segments ?? [], terms)
          return match === null ? [] : [{ record, match }]
        })
        const titledIds = new Set(titled.map((record) => record.id))
        const shownTitles = titled.slice(0, said.length > 0 ? SHOWN - 1 : SHOWN)
        const onlySaid = said.filter(({ record }) => !titledIds.has(record.id)).slice(0, SHOWN - shownTitles.length)
        return {
          threads: yield* Effect.forEach(
            [
              ...shownTitles.map((record) => hit(record, { _tag: 'Title' })),
              ...onlySaid.map(({ record, match }) => hit(record, match)),
            ],
            (effect) => effect,
            { concurrency: 8 },
          ),
          messages: yield* Effect.forEach(said.slice(0, MESSAGES), ({ record, match }) => hit(record, match), {
            concurrency: 8,
          }),
        }
      })

      return Search.of({ search })
    }),
  )
}

type Doc = { readonly stamp: number; readonly segments: readonly Segment[] }

/** Threads an empty query lists, rows of thread results, and message results at most. */
const RECENT = 3
const SHOWN = 5
const MESSAGES = 50
