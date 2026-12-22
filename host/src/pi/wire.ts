import { Schema } from 'effect'

// The shapes pi writes to its session files and to stdout in RPC mode, limited to the fields the host reads.
// pi owns these formats, so they keep pi's own `type` and `role` discriminants. Records of other types fail to
// decode and are skipped by the callers.

export const TextBlock = Schema.Struct({ type: Schema.Literal('text'), text: Schema.String })
export const ThinkingBlock = Schema.Struct({ type: Schema.Literal('thinking'), thinking: Schema.String })
export const ImageBlock = Schema.Struct({ type: Schema.Literal('image'), data: Schema.String, mimeType: Schema.String })
export type ImageBlock = typeof ImageBlock.Type
export const ToolCallBlock = Schema.Struct({
  type: Schema.Literal('toolCall'),
  id: Schema.String,
  name: Schema.String,
  arguments: Schema.Record(Schema.String, Schema.Unknown),
})
export type ToolCallBlock = typeof ToolCallBlock.Type
/** Block types newer than this host. */
const OtherBlock = Schema.Struct({ type: Schema.String })

/** Token counts and cost of one model call or tool. */
export const Usage = Schema.Struct({
  input: Schema.Number,
  output: Schema.Number,
  cacheRead: Schema.Number,
  cacheWrite: Schema.Number,
  totalTokens: Schema.Number,
  cost: Schema.Struct({ total: Schema.Number }),
})
export type Usage = typeof Usage.Type

export const UserContent = Schema.Union([
  Schema.String,
  Schema.Array(Schema.Union([TextBlock, ImageBlock, OtherBlock])),
])
export type UserContent = typeof UserContent.Type

export const UserMessage = Schema.Struct({
  role: Schema.Literal('user'),
  content: UserContent,
  timestamp: Schema.Number,
})
export type UserMessage = typeof UserMessage.Type

export const AssistantMessage = Schema.Struct({
  role: Schema.Literal('assistant'),
  content: Schema.Array(Schema.Union([TextBlock, ThinkingBlock, ToolCallBlock, OtherBlock])),
  provider: Schema.String,
  model: Schema.String,
  /** The pi thinking level requested for this response; older sessions lack it. */
  thinkingLevel: Schema.optionalKey(Schema.String),
  usage: Schema.optionalKey(Usage),
  stopReason: Schema.String,
  errorMessage: Schema.optionalKey(Schema.String),
  durationMs: Schema.optionalKey(Schema.Number),
  timestamp: Schema.Number,
})
export type AssistantMessage = typeof AssistantMessage.Type

/** Calls a tool (codemode) made to other tools, as pi records them on its result. */
export const NestedCalls = Schema.Struct({
  /** `status` is `ok`, `error`, or `unfinished` for a call the script left running. */
  calls: Schema.Array(Schema.Struct({ id: Schema.String, name: Schema.String, status: Schema.String })),
})

export const ToolResultMessage = Schema.Struct({
  role: Schema.Literal('toolResult'),
  toolCallId: Schema.String,
  toolName: Schema.String,
  content: Schema.Array(Schema.Union([TextBlock, OtherBlock])),
  details: Schema.optionalKey(Schema.Unknown),
  usage: Schema.optionalKey(Usage),
  nestedCalls: Schema.optionalKey(NestedCalls),
  isError: Schema.Boolean,
  timestamp: Schema.Number,
})
export type ToolResultMessage = typeof ToolResultMessage.Type

/** System prompts, extension messages, summaries and roles added by extensions. */
const OtherMessage = Schema.Struct({ role: Schema.String })

export const AgentMessage = Schema.Union([UserMessage, AssistantMessage, ToolResultMessage, OtherMessage])
export type AgentMessage = typeof AgentMessage.Type

// Session file entries (one JSON object per line).

export const SessionHeader = Schema.Struct({
  type: Schema.Literal('session'),
  id: Schema.String,
  cwd: Schema.String,
  timestamp: Schema.String,
  parentSession: Schema.optionalKey(Schema.String),
})
export type SessionHeader = typeof SessionHeader.Type

/** Every entry after the header links to its parent; the session is a tree and the view follows one path of it. */
export const EntryLink = Schema.Struct({ id: Schema.String, parentId: Schema.NullOr(Schema.String) })
export type EntryLink = typeof EntryLink.Type

export const MessageEntry = Schema.Struct({ type: Schema.Literal('message'), id: Schema.String, message: AgentMessage })
export const SessionInfoEntry = Schema.Struct({
  type: Schema.Literal('session_info'),
  id: Schema.String,
  name: Schema.optionalKey(Schema.String),
})
export const CompactionEntry = Schema.Struct({
  type: Schema.Literal('compaction'),
  id: Schema.String,
  tokensBefore: Schema.Number,
})
export const ModelChangeEntry = Schema.Struct({
  type: Schema.Literal('model_change'),
  id: Schema.String,
  provider: Schema.String,
  modelId: Schema.String,
})
export const ThinkingLevelChangeEntry = Schema.Struct({
  type: Schema.Literal('thinking_level_change'),
  id: Schema.String,
  thinkingLevel: Schema.String,
})
/** Extension state; pier's own entries are described in `pier.ts`. */
export const CustomEntry = Schema.Struct({
  type: Schema.Literal('custom'),
  id: Schema.String,
  customType: Schema.String,
  data: Schema.optionalKey(Schema.Unknown),
})
export type CustomEntry = typeof CustomEntry.Type

/** The entries the view reads; other entry types (labels, context edits, …) are skipped. */
export const ViewEntry = Schema.Union([
  MessageEntry,
  SessionInfoEntry,
  CompactionEntry,
  ModelChangeEntry,
  ThinkingLevelChangeEntry,
  CustomEntry,
])
export type ViewEntry = typeof ViewEntry.Type

/** Any entry that carries usage, for the session's totals. */
export const UsageCarrier = Schema.Union([
  Schema.Struct({ type: Schema.Literal('message'), message: Schema.Struct({ usage: Usage }) }),
  Schema.Struct({ type: Schema.Literals(['compaction', 'branch_summary', 'usage']), usage: Usage }),
])

// RPC records on stdout.

const AssistantEvent = Schema.Union([
  Schema.Struct({
    type: Schema.Literals(['text_delta', 'thinking_delta', 'toolcall_delta']),
    contentIndex: Schema.Number,
    delta: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literals(['text_start', 'thinking_start', 'text_end', 'thinking_end']),
    contentIndex: Schema.Number,
  }),
  Schema.Struct({
    type: Schema.Literal('toolcall_start'),
    contentIndex: Schema.Number,
    id: Schema.String,
    toolName: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal('toolcall_end'), contentIndex: Schema.Number, toolCall: ToolCallBlock }),
])
export type AssistantEvent = typeof AssistantEvent.Type

const ToolOutput = Schema.Struct({ content: Schema.Array(Schema.Union([TextBlock, OtherBlock])) })

export const PiRecord = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('response'),
    id: Schema.optionalKey(Schema.String),
    command: Schema.String,
    success: Schema.Boolean,
    data: Schema.optionalKey(Schema.Unknown),
    error: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal('agent_start') }),
  Schema.Struct({ type: Schema.Literal('agent_settled'), aborted: Schema.Boolean }),
  Schema.Struct({ type: Schema.Literals(['message_start', 'message_end']), message: AgentMessage }),
  Schema.Struct({ type: Schema.Literal('message_update'), assistantMessageEvent: AssistantEvent }),
  Schema.Struct({
    type: Schema.Literal('tool_execution_start'),
    toolCallId: Schema.String,
    toolName: Schema.String,
    parentToolCallId: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal('tool_execution_update'),
    toolCallId: Schema.String,
    partialResult: ToolOutput,
    parentToolCallId: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal('tool_execution_end'),
    toolCallId: Schema.String,
    toolName: Schema.String,
    isError: Schema.Boolean,
    durationMs: Schema.optionalKey(Schema.Number),
    parentToolCallId: Schema.optionalKey(Schema.String),
  }),
  Schema.Struct({
    type: Schema.Literal('queue_update'),
    steering: Schema.Array(Schema.String),
    followUp: Schema.Array(Schema.String),
  }),
  Schema.Struct({ type: Schema.Literal('session_info_changed'), name: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ type: Schema.Literal('thinking_level_changed'), level: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('compaction_end'),
    result: Schema.optionalKey(Schema.Struct({ tokensBefore: Schema.Number, usage: Schema.optionalKey(Usage) })),
  }),
  Schema.Struct({ type: Schema.Literal('entry_appended'), entry: CustomEntry }),
  Schema.Struct({
    type: Schema.Literal('auto_retry_start'),
    attempt: Schema.Number,
    maxAttempts: Schema.Number,
    delayMs: Schema.Number,
    errorMessage: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal('auto_retry_end'), success: Schema.Boolean, attempt: Schema.Number }),
  Schema.Struct({
    type: Schema.Literal('extension_ui_request'),
    id: Schema.String,
    method: Schema.String,
    title: Schema.optionalKey(Schema.String),
    message: Schema.optionalKey(Schema.String),
    options: Schema.optionalKey(Schema.Array(Schema.String)),
    placeholder: Schema.optionalKey(Schema.String),
    prefill: Schema.optionalKey(Schema.String),
    timeout: Schema.optionalKey(Schema.Number),
    statusKey: Schema.optionalKey(Schema.String),
    statusText: Schema.optionalKey(Schema.String),
    notifyType: Schema.optionalKey(Schema.String),
    widgetKey: Schema.optionalKey(Schema.String),
    /** Missing when the extension removes its widget. */
    widgetLines: Schema.optionalKey(Schema.Array(Schema.String)),
  }),
])
export type PiRecord = typeof PiRecord.Type

export const decodePiRecord = Schema.decodeUnknownOption(Schema.fromJsonString(PiRecord))
export const decodeHeader = Schema.decodeUnknownOption(SessionHeader)
export const decodeEntryLink = Schema.decodeUnknownOption(EntryLink)
export const decodeViewEntry = Schema.decodeUnknownOption(ViewEntry)
export const decodeUsageCarrier = Schema.decodeUnknownOption(UsageCarrier)

export const isText = Schema.is(TextBlock)
export const isThinking = Schema.is(ThinkingBlock)
export const isImage = Schema.is(ImageBlock)
export const isToolCall = Schema.is(ToolCallBlock)
export const isUser = Schema.is(UserMessage)
export const isAssistant = Schema.is(AssistantMessage)
export const isToolResult = Schema.is(ToolResultMessage)

// Commands written to stdin.

const Images = Schema.optionalKey(Schema.Array(ImageBlock))

export const PiCommand = Schema.Union([
  Schema.Struct({
    type: Schema.Literal('prompt'),
    id: Schema.String,
    message: Schema.String,
    images: Images,
    streamingBehavior: Schema.optionalKey(Schema.Literals(['steer', 'followUp'])),
  }),
  Schema.Struct({
    type: Schema.Literals(['steer', 'follow_up']),
    id: Schema.String,
    message: Schema.String,
    images: Images,
  }),
  Schema.Struct({
    type: Schema.Literals([
      'abort',
      'get_state',
      'get_available_models',
      'get_available_thinking_levels',
      'get_session_stats',
      'clear_queue',
      'get_fork_messages',
      'clone',
      'abort_retry',
    ]),
    id: Schema.String,
  }),
  Schema.Struct({
    type: Schema.Literal('set_model'),
    id: Schema.String,
    provider: Schema.String,
    modelId: Schema.String,
  }),
  Schema.Struct({ type: Schema.Literal('set_thinking_level'), id: Schema.String, level: Schema.String }),
  Schema.Struct({ type: Schema.Literal('set_session_name'), id: Schema.String, name: Schema.String }),
  Schema.Struct({ type: Schema.Literal('fork'), id: Schema.String, entryId: Schema.String }),
  Schema.Struct({ type: Schema.Literal('new_session'), id: Schema.String, parentSession: Schema.String }),
  Schema.Struct({
    type: Schema.Literal('extension_ui_response'),
    id: Schema.String,
    value: Schema.optionalKey(Schema.String),
    confirmed: Schema.optionalKey(Schema.Boolean),
    cancelled: Schema.optionalKey(Schema.Boolean),
  }),
])
export type PiCommand = typeof PiCommand.Type

export const encodePiCommand = Schema.encodeSync(Schema.fromJsonString(PiCommand))

// Command responses, the part the host reads.

/** `get_state` data. */
export const PiState = Schema.Struct({
  sessionId: Schema.String,
  sessionFile: Schema.optionalKey(Schema.String),
  isStreaming: Schema.Boolean,
  model: Schema.optionalKey(Schema.Struct({ provider: Schema.String, id: Schema.String, name: Schema.String })),
  thinkingLevel: Schema.optionalKey(Schema.String),
})
export type PiState = typeof PiState.Type

export const ThinkingLevels = Schema.Struct({ levels: Schema.Array(Schema.String) })
export const ClearedQueue = Schema.Struct({
  steering: Schema.Array(Schema.String),
  followUp: Schema.Array(Schema.String),
})
export const ForkMessages = Schema.Struct({
  messages: Schema.Array(Schema.Struct({ entryId: Schema.String, text: Schema.String })),
})
export const Cancellable = Schema.Struct({ cancelled: Schema.Boolean })
export const SessionStats = Schema.Struct({
  tokens: Schema.Struct({ input: Schema.Number, output: Schema.Number }),
  cost: Schema.Number,
  /** `percent` is null right after a compaction; the field is missing without a model. */
  contextUsage: Schema.optionalKey(Schema.Struct({ percent: Schema.NullOr(Schema.Number) })),
})

/** A model of `get_available_models`. Fields beyond these (headers, compat) are dropped when decoding. */
export const PiModel = Schema.Struct({
  provider: Schema.String,
  id: Schema.String,
  name: Schema.String,
  api: Schema.String,
  baseUrl: Schema.String,
  /** `chat`, or a decision model such as a classifier, which the pickers leave out. */
  type: Schema.optionalKey(Schema.String),
  reasoning: Schema.Boolean,
  thinkingLevelMap: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(Schema.String))),
  input: Schema.Array(Schema.String),
  contextWindow: Schema.Number,
  maxTokens: Schema.Number,
  cost: Schema.Struct({ input: Schema.Number, output: Schema.Number }),
})
export type PiModel = typeof PiModel.Type
export const ModelList = Schema.Struct({ models: Schema.Array(Schema.Unknown) })
