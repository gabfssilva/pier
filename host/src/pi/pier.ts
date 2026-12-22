import { AutoCondition, CodemodeSetting, PermissionDecision, PermissionMode } from '@pier/protocol'
import { Schema } from 'effect'

// The contract between the host and the pier pi extension (`host/extension/pier.ts`).

/** The `setStatus` key under which the extension reports `PierStatus`. */
export const STATUS_KEY = 'pier'

/** Prefix of the `select` title of an Ask first dialog; a `PermissionRequest` JSON follows it. */
export const PERMISSION_TITLE = 'pier:permission'

/** The tool the model titles a new thread with; the timeline leaves its call out. */
export const TITLE_TOOL = 'title_thread'

export const SETTINGS_ENTRY = 'pier-settings'
export const PERMISSION_ENTRY = 'pier-permission'
export const CHECKPOINT_ENTRY = 'pier-checkpoint'
/** Who started the thread's runs, for `auto`; written once, at the session's start. */
export const ORIGIN_ENTRY = 'pier-origin'

/** The `setStatus` key under which the extension reports a `ModelLoad` while a local model loads. */
export const LOADING_KEY = 'pier-loading'

export const PierStatus = Schema.Struct({
  permission: PermissionMode,
  codemode: Schema.Struct({ setting: CodemodeSetting, effective: Schema.Boolean }),
})
export type PierStatus = typeof PierStatus.Type

export const PermissionRequest = Schema.Struct({
  title: Schema.String,
  subjects: Schema.Array(Schema.String),
  /** The calls of one codemode script, asked about before it runs. */
  batch: Schema.Boolean,
})
export type PermissionRequest = typeof PermissionRequest.Type

/** The options of the Ask first `select`, in the order the extension offers them. */
export const PERMISSION_OPTIONS = {
  once: 'once',
  thread: 'thread',
  denied: 'deny',
} as const satisfies Record<PermissionDecision, string>

export const SettingsData = Schema.Struct({ permission: PermissionMode, codemode: CodemodeSetting })
export type SettingsData = typeof SettingsData.Type

export const OriginData = Schema.Struct({ origin: AutoCondition })
export type OriginData = typeof OriginData.Type

export const PermissionData = Schema.Struct({
  decision: PermissionDecision,
  subjects: Schema.Array(Schema.String),
  /** The grant keys of a `thread` decision; sessions from before keys were saved lack them. */
  keys: Schema.optionalKey(Schema.Array(Schema.String)),
  /** Unix milliseconds. */
  at: Schema.Number,
})
export type PermissionData = typeof PermissionData.Type

export const CheckpointData = Schema.Struct({
  /** `refs/pier/checkpoints/<session id>/<n>`: a commit whose tree is the working tree after the run. */
  ref: Schema.String,
  /** Files the run changed. */
  files: Schema.Number,
  /** Absolute paths of those files. */
  paths: Schema.Array(Schema.String),
})
export type CheckpointData = typeof CheckpointData.Type

export const CHECKPOINT_REF_PREFIX = 'refs/pier/checkpoints/'

/** The command that runs the latest turn again, and the hidden message it sends pi. */
export const RETRY_COMMAND = 'pier-retry'
export const RETRY_MESSAGE = 'pier-retry'

/** The file in pier's folder that says who holds a session open in a terminal: `TerminalLock` by session id. */
export const TERMINAL_LOCKS = 'terminal.json'

/**
 * A session pier opened in a terminal. `holder` is `terminal` while the terminal runs it; `pier` once pier took it back,
 * which leaves the terminal read-only.
 */
export const TerminalLock = Schema.Struct({ holder: Schema.Literals(['terminal', 'pier']), pid: Schema.Number })
export type TerminalLock = typeof TerminalLock.Type
export const TerminalLocks = Schema.Record(Schema.String, TerminalLock)
export type TerminalLocks = typeof TerminalLocks.Type

/** Prefix of the error `notify` the `/pier-restore` command sends when it could not restore. */
export const RESTORE_FAILED = 'pier-restore failed: '
