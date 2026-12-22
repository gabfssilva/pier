import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { ProjectColor, ThreadId, ThreadShelf, ThreadStatus } from './model.ts'

/** Why a thread is in the results. */
export const SearchMatch = Schema.TaggedUnion({
  /** The query is empty and the thread changed lately. */
  Recent: {},
  Title: {},
  /** The query is in the thread's messages: the text around it, and whether that text is code (a command, a path). */
  Content: { excerpt: Schema.String, code: Schema.Boolean },
})
export type SearchMatch = typeof SearchMatch.Type

export const ThreadHit = Schema.Struct({
  id: ThreadId,
  title: Schema.String,
  color: ProjectColor,
  status: ThreadStatus,
  /** Set while the thread is settled or snoozed. */
  shelf: Schema.NullOr(ThreadShelf),
  match: SearchMatch,
})
export type ThreadHit = typeof ThreadHit.Type

export const SearchResults = Schema.Struct({
  /** For an empty query the threads changed last; otherwise threads whose title matches, then ones whose messages do. */
  threads: Schema.Array(ThreadHit),
  /** Every thread whose messages hold the query, newest first. */
  messages: Schema.Array(ThreadHit),
})
export type SearchResults = typeof SearchResults.Type

/** Search and the command palette (Search board). */
export class SearchRpcs extends RpcGroup.make(
  /** Searches every thread, settled and snoozed ones included, by title and by what was said in it. */
  Rpc.make('Search', { payload: { query: Schema.String }, success: SearchResults }),
) {}
