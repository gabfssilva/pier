import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { Ask, ProjectColor, ThreadId } from './model.ts'

/** Where an item counts: Needs you, Failed and Done have tabs; a missed run counts under All only. */
export const InboxStatus = Schema.Literals(['needs-you', 'failed', 'missed', 'done'])
export type InboxStatus = typeof InboxStatus.Type

/** The button on an item's row: Retry a failed run, Run now a missed one, Review changes of a finished thread. */
export const InboxAction = Schema.Literals(['retry', 'run-now', 'review-changes'])
export type InboxAction = typeof InboxAction.Type

/** What a host service publishes to the Inbox. Publishing the same `key` again replaces the item. */
export const InboxEntry = Schema.Struct({
  key: Schema.String,
  status: InboxStatus,
  title: Schema.String,
  /** The line under the title: an error, the reason a run was missed. Text in backticks shows as code. */
  detail: Schema.NullOr(Schema.String),
  /** The project folder the item belongs to; for an item of a thread, null takes the thread's. */
  project: Schema.NullOr(Schema.String),
  /** The thread the item opens. */
  threadId: Schema.NullOr(ThreadId),
  action: Schema.NullOr(InboxAction),
  /** Unix milliseconds. A new value makes a replaced item unread again. */
  at: Schema.Number,
})
export type InboxEntry = typeof InboxEntry.Type

/** An item as the Inbox shows it. */
export const InboxItem = Schema.Struct({
  id: Schema.String,
  status: InboxStatus,
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  /** The item's thread had been snoozed; the item waited for the snooze to end. */
  woke: Schema.Boolean,
  project: Schema.NullOr(Schema.Struct({ path: Schema.String, name: Schema.String, color: ProjectColor })),
  thread: Schema.NullOr(Schema.Struct({ id: ThreadId, title: Schema.String, branch: Schema.NullOr(Schema.String) })),
  action: Schema.NullOr(InboxAction),
  /** The approval or question the item waits on; it is answered with `AnswerAsk`. */
  ask: Schema.NullOr(Ask),
  /** Unix milliseconds. */
  at: Schema.Number,
  read: Schema.Boolean,
})
export type InboxItem = typeof InboxItem.Type

/** The Inbox could not save its state, or an item's action failed; `message` says why. */
export class InboxError extends Schema.TaggedError<InboxError>()('InboxError', {
  message: Schema.String,
}) {}

/** The Inbox: what needs the user across threads, workflows and schedules (Inbox board). */
export class InboxRpcs extends RpcGroup.make(
  /** Every item, newest first. */
  Rpc.make('WatchInbox', { success: Schema.Array(InboxItem), stream: true }),
  Rpc.make('MarkInboxRead', { payload: { ids: Schema.Array(Schema.String) }, error: InboxError }),
  Rpc.make('MarkAllInboxRead', { error: InboxError }),
  /** The user opened a thread: its items are read, and the reminder that it woke from snooze is done. */
  Rpc.make('SeenThread', { payload: { threadId: ThreadId }, error: InboxError }),
  /** Runs the action on an item's row (Retry, Run now); Review changes is navigation and needs no call. */
  Rpc.make('InboxAct', { payload: { id: Schema.String, action: InboxAction }, error: InboxError }),
) {}
