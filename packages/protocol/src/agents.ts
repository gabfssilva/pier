import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { ThreadId } from './model.ts'

/** `stopped`: the child's run was stopped before it ended. */
export const ChildStatus = Schema.Literals(['queued', 'working', 'needs-you', 'done', 'failed', 'stopped'])
export type ChildStatus = typeof ChildStatus.Type

/** `ready`: a child in a worktree of its own changed files there that the parent's checkout does not have yet. */
export const PatchState = Schema.Literals(['none', 'ready', 'applied'])
export type PatchState = typeof PatchState.Type

/** A child thread as its parent shows it: one row of the card under the call that started it. */
export const ChildThread = Schema.Struct({
  threadId: ThreadId,
  /** The parent's tool call that started the child; a call a codemode script made names the script's call. */
  call: Schema.NullOr(Schema.String),
  name: Schema.String,
  status: ChildStatus,
  /** What the child does now, or what it returned. */
  line: Schema.String,
  /** The display name of the model that answers. */
  model: Schema.NullOr(Schema.String),
  /** Unix milliseconds; null while the child waits for a slot. */
  startedAt: Schema.NullOr(Schema.Number),
  /** Unix milliseconds the child's latest run ended; null while it works or waits. */
  endedAt: Schema.NullOr(Schema.Number),
  /** What the child returned to its parent. */
  answer: Schema.String,
  patch: PatchState,
})
export type ChildThread = typeof ChildThread.Type

/** A child's patch could not be applied; `message` says why. */
export class AgentError extends Schema.TaggedError<AgentError>()('AgentError', {
  message: Schema.String,
}) {}

/** Child threads: agents a thread starts, their slots and roll-ups (Agents board). */
export class AgentsRpcs extends RpcGroup.make(
  /** The children of a thread in the order they started, then every change to them. */
  Rpc.make('WatchChildren', { payload: { threadId: ThreadId }, success: Schema.Array(ChildThread), stream: true }),
  /** Applies what a child changed in its worktree to its parent's checkout. */
  Rpc.make('ApplyChildPatch', { payload: { threadId: ThreadId }, error: AgentError }),
) {}
