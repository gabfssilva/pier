import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { AgentsRpcs } from './agents.ts'
import { AppsRpcs } from './apps.ts'
import { InboxRpcs } from './inbox.ts'
import { McpRpcs } from './mcp.ts'
import {
  AskAnswer,
  Attachment,
  AutoRule,
  Changes,
  CodemodeSetting,
  ComposerDefaults,
  Delivery,
  FileDiff,
  Folder,
  History,
  ModelRef,
  ModelSettings,
  NewThread,
  PermissionMode,
  Queue,
  QueueKind,
  ShelfItem,
  Sidebar,
  ThinkingLevel,
  ThreadId,
  ThreadShelf,
} from './model.ts'
import { PackagesRpcs } from './packages.ts'
import { ThreadPatch } from './patch.ts'
import { PreviewRpcs } from './preview.ts'
import { RemoteRpcs } from './remote.ts'
import { SearchRpcs } from './search.ts'
import { UpdatesRpcs } from './updates.ts'
import { ViewsRpcs } from './views.ts'
import { WorkflowsRpcs } from './workflows.ts'

export class ThreadNotFound extends Schema.TaggedError<ThreadNotFound>()('ThreadNotFound', {
  threadId: Schema.String,
}) {}

/** pi refused a command or its process could not run. `message` comes from pi or from the operating system. */
export class PiError extends Schema.TaggedError<PiError>()('PiError', {
  message: Schema.String,
}) {}

/** A git or gh command failed; `message` is its error output. */
export class GitError extends Schema.TaggedError<GitError>()('GitError', {
  message: Schema.String,
}) {}

/** pier's own files under `~/.pier` or pi's settings could not be read or written. */
export class SettingsError extends Schema.TaggedError<SettingsError>()('SettingsError', {
  message: Schema.String,
}) {}

const ThreadErrors = Schema.Union([ThreadNotFound, PiError])

/** Threads, the inspector, new threads and Settings · Models. */
export class CoreRpcs extends RpcGroup.make(
  Rpc.make('WatchSidebar', { success: Sidebar, stream: true }),
  Rpc.make('WatchShelf', { payload: { shelf: ThreadShelf }, success: Schema.Array(ShelfItem), stream: true }),

  // A thread
  Rpc.make('WatchThread', {
    payload: { threadId: ThreadId },
    success: ThreadPatch,
    error: ThreadNotFound,
    stream: true,
  }),
  Rpc.make('StartThread', {
    payload: { thread: NewThread },
    success: ThreadId,
    error: Schema.Union([PiError, GitError]),
  }),
  Rpc.make('Send', {
    payload: { threadId: ThreadId, text: Schema.String, attachments: Schema.Array(Attachment), delivery: Delivery },
    error: ThreadErrors,
  }),
  /** Stops the run; returns the messages that were queued, which did not reach pi, for the composer to take back. */
  Rpc.make('Stop', { payload: { threadId: ThreadId }, success: Queue, error: ThreadErrors }),
  /**
   * Runs the latest turn again from where it ended, in a new pi process when pi exited. `model`, when set, answers
   * this run only; the thread's model comes back after it.
   */
  Rpc.make('Retry', { payload: { threadId: ThreadId, model: Schema.NullOr(ModelRef) }, error: ThreadErrors }),
  /** Opens the thread in pi in Terminal; the thread is read-only here until `TakeOver`. */
  Rpc.make('OpenInTerminal', { payload: { threadId: ThreadId }, error: ThreadErrors }),
  /** Takes the thread back from the terminal, which turns read-only. */
  Rpc.make('TakeOver', { payload: { threadId: ThreadId }, error: ThreadErrors }),
  Rpc.make('AnswerAsk', {
    payload: { threadId: ThreadId, askId: Schema.String, answer: AskAnswer },
    error: ThreadNotFound,
  }),
  /** Steer now: the queued follow-up at `index` goes to pi as a steer. */
  Rpc.make('PromoteQueued', { payload: { threadId: ThreadId, index: Schema.Number }, error: ThreadErrors }),
  Rpc.make('RemoveQueued', {
    payload: { threadId: ThreadId, kind: QueueKind, index: Schema.Number },
    error: ThreadErrors,
  }),
  Rpc.make('SetModel', {
    payload: { threadId: ThreadId, model: ModelRef, level: Schema.NullOr(ThinkingLevel) },
    error: ThreadErrors,
  }),
  Rpc.make('SetPermission', { payload: { threadId: ThreadId, mode: PermissionMode }, error: ThreadErrors }),
  Rpc.make('SetCodemode', { payload: { threadId: ThreadId, setting: CodemodeSetting }, error: ThreadErrors }),
  Rpc.make('Rename', { payload: { threadId: ThreadId, title: Schema.NonEmptyString }, error: ThreadErrors }),
  /** A new thread with this thread's conversation up to `entryId`, or all of it when null. */
  Rpc.make('Fork', {
    payload: { threadId: ThreadId, entryId: Schema.NullOr(Schema.String) },
    success: ThreadId,
    error: ThreadErrors,
  }),
  Rpc.make('SetPinned', { payload: { threadId: ThreadId, pinned: Schema.Boolean }, error: SettingsError }),
  /** Hides the thread until `until` (Unix milliseconds); null wakes it. */
  Rpc.make('Snooze', { payload: { threadId: ThreadId, until: Schema.NullOr(Schema.Number) }, error: SettingsError }),
  Rpc.make('Settle', { payload: { threadId: ThreadId, settled: Schema.Boolean }, error: SettingsError }),
  Rpc.make('RestoreCheckpoint', {
    payload: { threadId: ThreadId, checkpointId: Schema.String },
    error: Schema.Union([ThreadNotFound, PiError, GitError]),
  }),

  // The inspector
  Rpc.make('WatchChanges', { payload: { threadId: ThreadId }, success: Changes, error: ThreadNotFound, stream: true }),
  Rpc.make('GetDiff', {
    payload: { threadId: ThreadId, path: Schema.String },
    success: FileDiff,
    error: Schema.Union([ThreadNotFound, GitError]),
  }),
  Rpc.make('RevertFile', {
    payload: { threadId: ThreadId, path: Schema.String },
    error: Schema.Union([ThreadNotFound, GitError]),
  }),
  Rpc.make('StageFile', {
    payload: { threadId: ThreadId, path: Schema.String, staged: Schema.Boolean },
    error: Schema.Union([ThreadNotFound, GitError]),
  }),
  /** Commits the changed files with `message`; returns the short commit. */
  Rpc.make('Commit', {
    payload: { threadId: ThreadId, message: Schema.String },
    success: Schema.String,
    error: Schema.Union([ThreadNotFound, GitError]),
  }),
  /** Pushes the branch and opens a pull request; returns its URL. */
  Rpc.make('OpenPr', {
    payload: { threadId: ThreadId },
    success: Schema.String,
    error: Schema.Union([ThreadNotFound, GitError]),
  }),
  Rpc.make('WatchHistory', { payload: { threadId: ThreadId }, success: History, error: ThreadNotFound, stream: true }),

  // A new thread
  Rpc.make('GetFolder', { payload: { path: Schema.String }, success: Folder, error: GitError }),
  /** Adds a folder to the projects; returns its path. */
  Rpc.make('AddProject', { payload: { path: Schema.String }, success: Schema.String, error: SettingsError }),
  Rpc.make('SetTrust', { payload: { path: Schema.String, trusted: Schema.Boolean }, error: SettingsError }),
  Rpc.make('GetComposerDefaults', { payload: { cwd: Schema.String }, success: ComposerDefaults, error: PiError }),

  // Settings
  Rpc.make('WatchModelSettings', {
    success: ModelSettings,
    error: Schema.Union([PiError, SettingsError]),
    stream: true,
  }),
  Rpc.make('SetDefaultModel', {
    payload: { model: Schema.NullOr(ModelRef), level: Schema.NullOr(ThinkingLevel) },
    error: SettingsError,
  }),
  Rpc.make('SetAutoRules', { payload: { rules: Schema.Array(AutoRule) }, error: SettingsError }),
  Rpc.make('SetModelInAuto', { payload: { model: ModelRef, inAuto: Schema.Boolean }, error: SettingsError }),
  /**
   * Opens Terminal with pi's `/login` for a subscription provider and completes once the provider's credential changed;
   * returns when, in Unix milliseconds.
   */
  Rpc.make('SignIn', { payload: { provider: Schema.String }, success: Schema.Number, error: PiError }),
) {}

/** The API the host serves to every window and device: the core and each area's own group. */
export const HostRpcs = CoreRpcs.merge(
  SearchRpcs,
  InboxRpcs,
  PackagesRpcs,
  McpRpcs,
  WorkflowsRpcs,
  PreviewRpcs,
  UpdatesRpcs,
  RemoteRpcs,
  AgentsRpcs,
  ViewsRpcs,
  AppsRpcs,
)
