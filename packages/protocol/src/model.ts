import { Schema } from 'effect'
import { View } from './ui.ts'

/** A pi session id; a thread is one pi session. */
export const ThreadId = Schema.String.pipe(Schema.brand('ThreadId'))
export type ThreadId = typeof ThreadId.Type

/** What the sidebar and the thread header show for a thread. */
export const ThreadStatus = Schema.Literals(['working', 'needs-you', 'done', 'failed', 'queued'])
export type ThreadStatus = typeof ThreadStatus.Type

/** The five project colours, assigned in the order projects are added. */
export const ProjectColor = Schema.Literals(['coral', 'blue', 'amber', 'teal', 'violet'])
export type ProjectColor = typeof ProjectColor.Type

export const ThreadSummary = Schema.Struct({
  id: ThreadId,
  title: Schema.String,
  /** The folder pi runs in: the project folder, or the thread's own worktree. */
  cwd: Schema.String,
  /** Unix milliseconds of the last change to the session file. */
  updatedAt: Schema.Number,
  status: ThreadStatus,
  /** The thread this one was forked or spawned from, when it is a child thread. */
  parentId: Schema.NullOr(ThreadId),
  /** The thread runs in a worktree of its own. */
  worktree: Schema.Boolean,
  pinned: Schema.Boolean,
})
export type ThreadSummary = typeof ThreadSummary.Type

export const Project = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  color: ProjectColor,
  branch: Schema.NullOr(Schema.String),
  /** Threads that are neither settled nor snoozed, newest first. Child threads follow their parent. */
  threads: Schema.Array(ThreadSummary),
})
export type Project = typeof Project.Type

/** A pinned thread with the square of its project. */
export const PinnedThread = Schema.Struct({
  thread: ThreadSummary,
  color: ProjectColor,
})
export type PinnedThread = typeof PinnedThread.Type

export const Account = Schema.Struct({
  /** The full name of the macOS user. */
  name: Schema.String,
})
export type Account = typeof Account.Type

export const Sidebar = Schema.Struct({
  account: Account,
  pinned: Schema.Array(PinnedThread),
  projects: Schema.Array(Project),
  snoozed: Schema.Number,
  settled: Schema.Number,
})
export type Sidebar = typeof Sidebar.Type

/** A list of threads outside the projects: the Snoozed and Settled pages. */
export const ThreadShelf = Schema.Literals(['snoozed', 'settled'])
export type ThreadShelf = typeof ThreadShelf.Type

export const ShelfItem = Schema.Struct({
  thread: ThreadSummary,
  projectName: Schema.String,
  color: ProjectColor,
  /** Unix milliseconds: when a snoozed thread comes back, or when a thread was settled. */
  at: Schema.Number,
})
export type ShelfItem = typeof ShelfItem.Type

export const ToolStatus = Schema.Literals(['running', 'done', 'failed'])
export type ToolStatus = typeof ToolStatus.Type

/** Lines a file edit added and removed. */
export const EditCount = Schema.Struct({
  path: Schema.String,
  added: Schema.Number,
  removed: Schema.Number,
})
export type EditCount = typeof EditCount.Type

/** A tool call a codemode script made. */
export const ScriptCall = Schema.Struct({ id: Schema.String, name: Schema.String, status: ToolStatus })
export type ScriptCall = typeof ScriptCall.Type

/** A codemode call: the script pi wrote and what it did. */
export const Script = Schema.Struct({
  /** The script so far while pi writes it, then all of it. */
  code: Schema.String,
  /** pi is still writing the script. */
  writing: Schema.Boolean,
  /** The calls the script made, in the order they started. */
  calls: Schema.Array(ScriptCall),
  /** Bytes of output the script returned to the model, once it ended. */
  returnedBytes: Schema.NullOr(Schema.Number),
})
export type Script = typeof Script.Type

export const PermissionDecision = Schema.Literals(['once', 'thread', 'denied'])
export type PermissionDecision = typeof PermissionDecision.Type

/** One row of a turn's timeline: the work pi did before its answer. */
export const Step = Schema.TaggedUnion({
  /** `streaming` while pi is still thinking: the row reads Thinking and has no duration. */
  Thought: {
    id: Schema.String,
    text: Schema.String,
    durationMs: Schema.NullOr(Schema.Number),
    streaming: Schema.Boolean,
  },
  Tool: {
    id: Schema.String,
    name: Schema.String,
    /** The argument that says what the call did: a command, a path, a pattern. */
    summary: Schema.String,
    status: ToolStatus,
    /** Unix milliseconds the call started; null when the session does not say. */
    startedAt: Schema.NullOr(Schema.Number),
    durationMs: Schema.NullOr(Schema.Number),
    /** The tail of the result text, capped by the host. */
    output: Schema.String,
    /** Set for `edit` and `write`. */
    edit: Schema.NullOr(EditCount),
    /** Set for `codemode`. */
    script: Schema.NullOr(Script),
    /** Set for `pier_show` once its arguments are complete. */
    view: Schema.NullOr(View),
  },
  Note: { id: Schema.String, text: Schema.String },
  Compacted: { id: Schema.String, tokensBefore: Schema.Number },
  /** An approval pi asked for under Ask first, once answered. */
  Permission: {
    id: Schema.String,
    decision: PermissionDecision,
    /** The commands, or the edits, the approval covered. */
    subjects: Schema.Array(Schema.String),
    /** Unix milliseconds. */
    at: Schema.Number,
  },
  /** pier saved the working tree after pi changed files. */
  Checkpoint: { id: Schema.String, files: Schema.Number },
  /** pi retries a response that failed with an error a retry can fix, such as a rate limit. */
  Retry: {
    id: Schema.String,
    provider: Schema.String,
    error: Schema.String,
    attempt: Schema.Number,
    maxAttempts: Schema.Number,
    /** Unix milliseconds the attempt starts. */
    at: Schema.Number,
    /** `waiting` until the attempt ends; `answered` when it got a response. */
    state: Schema.Literals(['waiting', 'answered', 'failed']),
  },
})
export type Step = typeof Step.Type

/** `exited`: the pi process ended while the turn ran; the turn's `error` holds what pi last wrote to stderr. */
export const TurnStatus = Schema.Literals(['working', 'done', 'failed', 'aborted', 'exited'])
export type TurnStatus = typeof TurnStatus.Type

/** A file sent with a message. Images carry a URL the host serves; other files are only named. */
export const AttachmentRef = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  /** Host-relative URL of an image, for its thumbnail. */
  url: Schema.NullOr(Schema.String),
})
export type AttachmentRef = typeof AttachmentRef.Type

export const Turn = Schema.Struct({
  id: Schema.String,
  /** The session entry of the prompt, used to fork from it. */
  entryId: Schema.NullOr(Schema.String),
  prompt: Schema.String,
  attachments: Schema.Array(AttachmentRef),
  /** The prompt was a steer that reached pi while it worked. */
  steered: Schema.Boolean,
  steps: Schema.Array(Step),
  answer: Schema.String,
  status: TurnStatus,
  error: Schema.NullOr(Schema.String),
  model: Schema.NullOr(Schema.String),
  /** The provider of the latest response, which a failure names. */
  provider: Schema.NullOr(Schema.String),
  /** Unix milliseconds. */
  startedAt: Schema.Number,
  durationMs: Schema.NullOr(Schema.Number),
})
export type Turn = typeof Turn.Type

/** A dialog an extension opened that waits for the user. */
export const Ask = Schema.TaggedUnion({
  /** Ask first: pi wants to run commands or edit files. */
  Permission: {
    id: Schema.String,
    /** `Run 2 commands`, `Edit 1 file`. */
    title: Schema.String,
    subjects: Schema.Array(Schema.String),
    /** The calls of one codemode script, approved before it runs. */
    batch: Schema.Boolean,
  },
  Dialog: {
    id: Schema.String,
    kind: Schema.Literals(['select', 'confirm', 'input', 'editor']),
    title: Schema.String,
    message: Schema.NullOr(Schema.String),
    options: Schema.Array(Schema.String),
    placeholder: Schema.NullOr(Schema.String),
    /** The text an editor dialog starts with. */
    prefill: Schema.NullOr(Schema.String),
  },
})
export type Ask = typeof Ask.Type

export const AskAnswer = Schema.TaggedUnion({
  Value: { value: Schema.String },
  Confirmed: { confirmed: Schema.Boolean },
  /** The answer to a Permission ask. */
  Permission: { decision: PermissionDecision },
  Cancelled: {},
})
export type AskAnswer = typeof AskAnswer.Type

export const Queue = Schema.Struct({
  steering: Schema.Array(Schema.String),
  followUp: Schema.Array(Schema.String),
})
export type Queue = typeof Queue.Type

export const QueueKind = Schema.Literals(['steering', 'followUp'])
export type QueueKind = typeof QueueKind.Type

export const ModelRef = Schema.Struct({ provider: Schema.String, id: Schema.String })
export type ModelRef = typeof ModelRef.Type

export const ThinkingLevel = Schema.Literals(['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'])
export type ThinkingLevel = typeof ThinkingLevel.Type

/** The model pill: what is selected, and what answered last when the selection is a router such as `auto`. */
export const ThreadModel = Schema.Struct({
  selected: Schema.NullOr(Schema.Struct({ ref: ModelRef, name: Schema.String })),
  level: Schema.NullOr(ThinkingLevel),
  levels: Schema.Array(ThinkingLevel),
  /** The physical model and level of the latest response, when it differs from the selection. */
  routed: Schema.NullOr(Schema.Struct({ name: Schema.String, level: Schema.NullOr(ThinkingLevel) })),
})
export type ThreadModel = typeof ThreadModel.Type

export const PermissionMode = Schema.Literals(['ask', 'auto'])
export type PermissionMode = typeof PermissionMode.Type

export const CodemodeSetting = Schema.Literals(['default', 'on', 'off'])
export type CodemodeSetting = typeof CodemodeSetting.Type

/** `default` follows the project's `defaultTools`; `effective` is what pi runs with. */
export const Codemode = Schema.Struct({
  setting: CodemodeSetting,
  effective: Schema.Boolean,
})
export type Codemode = typeof Codemode.Type

export const Usage = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  /** US dollars. */
  cost: Schema.Number,
  /** Percent of the context window in use; null right after a compaction or without a model. */
  contextPercent: Schema.NullOr(Schema.Number),
})
export type Usage = typeof Usage.Type

/** `ask`: the folder has `.pi` resources and no trust decision yet. */
export const Trust = Schema.Literals(['trusted', 'ask', 'declined', 'not-needed'])
export type Trust = typeof Trust.Type

/** Lines an extension shows in a terminal widget, which pier shows as text. */
export const Widget = Schema.Struct({ key: Schema.String, lines: Schema.Array(Schema.String) })
export type Widget = typeof Widget.Type

/** A local model its server loads before it answers; `loadedInMs` once it has. */
export const ModelLoad = Schema.Struct({
  model: Schema.String,
  /** The server's estimate from earlier loads, or null before it has one. */
  percent: Schema.NullOr(Schema.Number),
  loadedInMs: Schema.NullOr(Schema.Number),
})
export type ModelLoad = typeof ModelLoad.Type

/** Everything about a thread except its turns. */
export const ThreadMeta = Schema.Struct({
  id: ThreadId,
  title: Schema.String,
  cwd: Schema.String,
  /** The project folder the thread belongs to; equals `cwd` unless the thread has its own worktree. */
  project: Schema.String,
  projectName: Schema.String,
  color: ProjectColor,
  branch: Schema.NullOr(Schema.String),
  worktree: Schema.Boolean,
  /** The thread this one was forked from, or the thread that started it as a child thread. */
  parent: Schema.NullOr(
    Schema.Struct({ id: ThreadId, title: Schema.String, kind: Schema.Literals(['fork', 'child']) }),
  ),
  status: ThreadStatus,
  model: ThreadModel,
  permission: PermissionMode,
  codemode: Codemode,
  usage: Usage,
  queue: Queue,
  asks: Schema.Array(Ask),
  pinned: Schema.Boolean,
  /** Unix milliseconds, while snoozed. */
  snoozedUntil: Schema.NullOr(Schema.Number),
  settled: Schema.Boolean,
  /** Whether the project's `.pi` resources load. */
  trust: Trust,
  widgets: Schema.Array(Widget),
  /** pi runs this thread in a terminal pier opened; the thread is read-only here until pier takes it back. */
  inTerminal: Schema.Boolean,
  loading: Schema.NullOr(ModelLoad),
})
export type ThreadMeta = typeof ThreadMeta.Type

export const ThreadView = Schema.Struct({
  meta: ThreadMeta,
  turns: Schema.Array(Turn),
})
export type ThreadView = typeof ThreadView.Type

/** How a message reaches pi: a new prompt when idle, or one of the two queues while a run works. */
export const Delivery = Schema.Literals(['prompt', 'steer', 'followUp'])
export type Delivery = typeof Delivery.Type

/** A file the user attached, sent inline. */
export const Attachment = Schema.Struct({
  name: Schema.String,
  mimeType: Schema.String,
  /** Base64 of the file. */
  data: Schema.String,
})
export type Attachment = typeof Attachment.Type

/** One file of the Changes tab. */
export const ChangedFile = Schema.Struct({
  path: Schema.String,
  added: Schema.Number,
  removed: Schema.Number,
  staged: Schema.Boolean,
})
export type ChangedFile = typeof ChangedFile.Type

export const Changes = Schema.Struct({
  files: Schema.Array(ChangedFile),
  /** `gh` is installed and the folder has a GitHub remote, so Open PR can work. */
  canOpenPr: Schema.Boolean,
})
export type Changes = typeof Changes.Type

export const DiffLine = Schema.Struct({
  kind: Schema.Literals(['context', 'add', 'del']),
  /** The line number on the side that has the line. */
  number: Schema.Number,
  text: Schema.String,
})
export type DiffLine = typeof DiffLine.Type

export const DiffHunk = Schema.Struct({
  header: Schema.String,
  lines: Schema.Array(DiffLine),
})
export type DiffHunk = typeof DiffHunk.Type

export const FileDiff = Schema.Struct({
  path: Schema.String,
  hunks: Schema.Array(DiffHunk),
  binary: Schema.Boolean,
})
export type FileDiff = typeof FileDiff.Type

/** One row of the History rail, in session order. */
export const HistoryNode = Schema.TaggedUnion({
  Prompt: { id: Schema.String, text: Schema.String, at: Schema.Number },
  Checkpoint: { id: Schema.String, files: Schema.Number },
  /** A thread forked from this one at this point. */
  Fork: { id: Schema.String, threadId: ThreadId, title: Schema.String, at: Schema.Number },
  Compacted: { id: Schema.String, turns: Schema.Number },
  Child: { id: Schema.String, threadId: ThreadId, title: Schema.String, status: ThreadStatus },
})
export type HistoryNode = typeof HistoryNode.Type

export const History = Schema.Struct({
  usage: Usage,
  /** Names of the models that produced paid responses, for the note beside the cost. */
  paidModels: Schema.Array(Schema.String),
  /** Names of the models on this machine that answered for free. */
  localModels: Schema.Array(Schema.String),
  /** Child threads this thread started, whose usage the totals include. */
  childThreads: Schema.Number,
  nodes: Schema.Array(HistoryNode),
})
export type History = typeof History.Type

/** What a new thread needs to know about the folder it starts in. */
export const Folder = Schema.Struct({
  path: Schema.String,
  name: Schema.String,
  color: ProjectColor,
  isGit: Schema.Boolean,
  branch: Schema.NullOr(Schema.String),
  branches: Schema.Array(Schema.String),
  trust: Trust,
  recent: Schema.Array(ThreadSummary),
})
export type Folder = typeof Folder.Type

export const Placement = Schema.TaggedUnion({
  /** Runs in the folder; a branch other than the current one is checked out first. */
  Local: { branch: Schema.NullOr(Schema.String) },
  /** pier creates the branch `wt/<name>` from `base` in a worktree of its own and runs the thread there. */
  Worktree: { base: Schema.NullOr(Schema.String) },
})
export type Placement = typeof Placement.Type

/** What a thread started from the Workflows or Triggers page is there to create; pi gets the guide to its files. */
export const ThreadGuide = Schema.Literals(['workflow', 'trigger'])
export type ThreadGuide = typeof ThreadGuide.Type

export const NewThread = Schema.Struct({
  cwd: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(Attachment),
  placement: Placement,
  model: Schema.NullOr(ModelRef),
  level: Schema.NullOr(ThinkingLevel),
  permission: PermissionMode,
  codemode: CodemodeSetting,
  guide: Schema.optionalKey(ThreadGuide),
})
export type NewThread = typeof NewThread.Type

/** The composer's starting values on the New thread page, from pi's settings and pier's. */
export const ComposerDefaults = Schema.Struct({
  model: ThreadModel,
  permission: PermissionMode,
  /** Whether the project's `defaultTools` turn codemode on. */
  codemodeDefault: Schema.Boolean,
})
export type ComposerDefaults = typeof ComposerDefaults.Type

export const ModelInfo = Schema.Struct({
  provider: Schema.String,
  id: Schema.String,
  name: Schema.String,
  reasoning: Schema.Boolean,
  input: Schema.Array(Schema.String),
  contextWindow: Schema.Number,
  maxTokens: Schema.Number,
  /** US dollars per million tokens. */
  cost: Schema.Struct({ input: Schema.Number, output: Schema.Number }),
  /** A router such as `auto` rather than a model a provider serves. */
  virtual: Schema.Boolean,
})
export type ModelInfo = typeof ModelInfo.Type

/** When `auto` uses a rule: the first rule that matches picks the model and the level. */
export const AutoCondition = Schema.Literals(['trigger', 'agent', 'otherwise'])
export type AutoCondition = typeof AutoCondition.Type

export const AutoRule = Schema.Struct({
  condition: AutoCondition,
  model: ModelRef,
  level: ThinkingLevel,
})
export type AutoRule = typeof AutoRule.Type

/** A decision `auto` made: the thread it routed, the rule's condition, and the model and level it picked. */
export const AutoRoute = Schema.Struct({
  threadTitle: Schema.String,
  /** The title of the thread's parent, for a child thread. */
  parentTitle: Schema.NullOr(Schema.String),
  condition: AutoCondition,
  /** The level the thread asked `auto` for. */
  requestedLevel: Schema.NullOr(ThinkingLevel),
  /** The display name of the model `auto` picked. */
  model: Schema.String,
  level: Schema.NullOr(ThinkingLevel),
  /** Unix milliseconds. */
  at: Schema.Number,
})
export type AutoRoute = typeof AutoRoute.Type

export const ProviderStatus = Schema.Literals(['connected', 'not-running', 'signed-in', 'signed-out'])
export type ProviderStatus = typeof ProviderStatus.Type

export const ProviderModel = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  contextWindow: Schema.Number,
  inAuto: Schema.Boolean,
})
export type ProviderModel = typeof ProviderModel.Type

export const Provider = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  status: ProviderStatus,
  kind: Schema.Literals(['local', 'remote', 'subscription']),
  /** `127.0.0.1:8123` for a local server. */
  address: Schema.NullOr(Schema.String),
  /** The API (`openai-completions`), `API key`, or the package that adds the provider. */
  via: Schema.NullOr(Schema.String),
  models: Schema.Array(ProviderModel),
})
export type Provider = typeof Provider.Type

export const ModelSettings = Schema.Struct({
  defaultModel: Schema.NullOr(ModelRef),
  defaultLevel: Schema.NullOr(ThinkingLevel),
  auto: Schema.Array(AutoRule),
  /** The latest decision `auto` made, in any thread. */
  lastRoute: Schema.NullOr(AutoRoute),
  providers: Schema.Array(Provider),
  /** Every model pi can use, for the pickers. */
  models: Schema.Array(ModelInfo),
})
export type ModelSettings = typeof ModelSettings.Type
