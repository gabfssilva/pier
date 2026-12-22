import { resolve } from 'node:path'
import type {
  Ask,
  ModelLoad,
  ModelRef,
  ProjectColor,
  Queue,
  ThinkingLevel,
  ThreadId,
  ThreadMeta,
  ThreadModel,
  ThreadStatus,
  ThreadView,
  Trust,
  Turn,
} from '@pier/protocol'
import { ModelLoad as ModelLoadSchema, ThinkingLevel as ThinkingLevelSchema } from '@pier/protocol'
import { Option, Schema } from 'effect'
import type { AgentLink } from '../agents/link.ts'
import { AGENT_ENTRY, decodeAgentLink } from '../agents/link.ts'
import type { PierStatus, SettingsData } from '../pi/pier.ts'
import {
  CHECKPOINT_ENTRY,
  CheckpointData,
  LOADING_KEY,
  PERMISSION_ENTRY,
  PERMISSION_TITLE,
  PermissionData,
  PermissionRequest,
  PierStatus as PierStatusSchema,
  SETTINGS_ENTRY,
  SettingsData as SettingsDataSchema,
  STATUS_KEY,
} from '../pi/pier.ts'
import type { SessionFile, UsageTotals } from '../pi/session.ts'
import type {
  AssistantEvent,
  AssistantMessage,
  CustomEntry,
  PiRecord,
  ToolResultMessage,
  UserMessage,
  ViewEntry,
} from '../pi/wire.ts'
import { isAssistant, isToolResult, isUser } from '../pi/wire.ts'
import type { PartialBlock, Prompt, RetryPart, TurnPart, TurnState } from './turns.ts'
import { newTurn, promptOf, renderTurn, tail, textOf } from './turns.ts'

/** A thread as the host holds it: settled turns are rendered once, the current turn is re-rendered as pi works. */
export type LiveThread = {
  readonly id: ThreadId
  readonly cwd: string
  readonly name: string | null
  readonly settled: readonly Turn[]
  readonly current: TurnState | null
  readonly turns: readonly Turn[]
  readonly running: boolean
  readonly queue: Queue
  readonly asks: readonly Ask[]
  /** The model the session selected, which may be a router such as `pier/auto`. */
  readonly selection: ModelRef | null
  readonly level: ThinkingLevel | null
  /** The levels pi reported for the selection while it runs; null means the catalog decides. */
  readonly levels: readonly ThinkingLevel[] | null
  /** The physical model and level of the latest response. */
  readonly lastResponse: { readonly ref: ModelRef; readonly level: ThinkingLevel | null } | null
  /** Tokens of the latest response, for the context ring; null right after a compaction. */
  readonly context: { readonly ref: ModelRef; readonly tokens: number | null } | null
  readonly usage: UsageTotals
  /** Models whose responses cost something, as `provider/id`. */
  readonly paid: ReadonlySet<string>
  /** Every model that answered, as `provider/id`. */
  readonly models: ReadonlySet<string>
  /** The context use pi reported after the latest run; null once a response or a compaction makes it stale. */
  readonly reported: { readonly contextPercent: number | null } | null
  /** What the pier extension reported while pi runs. */
  readonly pier: PierStatus | null
  /** The latest settings the extension saved in the session. */
  readonly settings: SettingsData | null
  /** Absolute paths of files the thread edited or that changed during its runs. */
  readonly touched: ReadonlySet<string>
  /** Terminal widgets extensions show, by widget key. */
  readonly widgets: ReadonlyMap<string, readonly string[]>
  /** pi runs the thread in a terminal pier opened, so the host only reads its session. */
  readonly inTerminal: boolean
  /** The local model its server is loading for the current request, as the extension last reported it. */
  readonly loading: ModelLoad | null
  /** Set for a child thread: the parent that started it and the agent it runs. */
  readonly agent: AgentLink | null
  /** A child thread that waits for a free slot before its first prompt goes to pi. */
  readonly queued: boolean
}

/** What a thread's meta needs from outside its session. */
export type ViewContext = {
  readonly project: string
  readonly projectName: string
  readonly color: ProjectColor
  readonly branch: string | null
  readonly worktree: boolean
  readonly parent: ThreadMeta['parent']
  readonly pinned: boolean
  readonly snoozedUntil: number | null
  readonly settled: boolean
  readonly trust: Trust
  /** Whether the project's `defaultTools` turn codemode on. */
  readonly codemodeDefault: boolean
  readonly catalog: (ref: ModelRef) => CatalogModel | null
}

/** What the host knows about a model from pi's catalog. */
export type CatalogModel = {
  readonly name: string
  readonly levels: readonly ThinkingLevel[]
  readonly contextWindow: number
  readonly virtual: boolean
}

export function fromHistory(id: ThreadId, cwd: string, session: Pick<SessionFile, 'entries' | 'usage'>): LiveThread {
  const entries = session.entries

  function partOf(entry: ViewEntry): readonly { readonly part: TurnPart; readonly endedAt: number | null }[] {
    switch (entry.type) {
      case 'compaction':
        return [{ part: { _tag: 'Compacted', id: entry.id, tokensBefore: entry.tokensBefore }, endedAt: null }]
      case 'custom':
        return Option.toArray(customPart(entry)).map((part) => ({ part, endedAt: null }))
      case 'message': {
        const message = entry.message
        if (isAssistant(message)) {
          return [{ part: { _tag: 'Assistant', message }, endedAt: message.timestamp + (message.durationMs ?? 0) }]
        }
        return isToolResult(message) ? [{ part: { _tag: 'ToolResult', message }, endedAt: message.timestamp }] : []
      }
      default:
        return []
    }
  }

  const messages = entries.flatMap((entry) => (entry.type === 'message' ? [entry] : []))

  // Each user message opens a turn; whatever comes before the first one forms a turn without a prompt.
  function turnOf(group: readonly ViewEntry[]): TurnState {
    const head = group[0]
    const user = head?.type === 'message' && isUser(head.message) ? head.message : null
    const parts = group.flatMap(partOf)
    const ends = parts.flatMap(({ endedAt }) => (endedAt === null ? [] : [endedAt]))
    const previous = head === undefined ? undefined : messages[messages.findIndex((entry) => entry.id === head.id) - 1]
    const prompt =
      user === null || head === undefined
        ? null
        : promptFor(id, user, head.id, previous !== undefined && isToolResult(previous.message))
    return {
      ...newTurn(head?.id ?? 'start', prompt, user?.timestamp ?? 0, false),
      parts: parts.map(({ part }) => part),
      endedAt: ends.at(-1) ?? user?.timestamp ?? null,
    }
  }

  const opens = entries.flatMap((entry, index) => (entry.type === 'message' && isUser(entry.message) ? [index] : []))
  const cuts = opens[0] === 0 ? opens : [0, ...opens]
  const turns = cuts
    .map((start, index) => turnOf(entries.slice(start, cuts[index + 1] ?? entries.length)))
    .filter((turn) => turn.prompt !== null || turn.parts.length > 0)
  // The latest turn stays open, so a retry or a checkpoint after the host restarted lands in it.
  const current = turns.at(-1) ?? null
  const settled = turns.slice(0, -1).map(renderTurn)

  const name = entries.flatMap((entry) => (entry.type === 'session_info' ? [entry.name ?? null] : [])).at(-1) ?? null
  const responses = messages.flatMap((entry) => (isAssistant(entry.message) ? [entry.message] : []))
  const last = responses.at(-1)
  const lastResponseIndex = entries.findLastIndex((entry) => entry.type === 'message' && isAssistant(entry.message))
  const compactedAfter = entries.slice(lastResponseIndex + 1).some((entry) => entry.type === 'compaction')
  const modelChange = entries.findLast((entry) => entry.type === 'model_change')
  const levelChange = entries.findLast((entry) => entry.type === 'thinking_level_change')
  const custom = entries.flatMap((entry) => (entry.type === 'custom' ? [entry] : []))

  return {
    id,
    cwd,
    name,
    settled,
    current,
    turns: current === null ? settled : [...settled, renderTurn(current)],
    running: false,
    queue: { steering: [], followUp: [] },
    asks: [],
    selection:
      modelChange?.type === 'model_change'
        ? { provider: modelChange.provider, id: modelChange.modelId }
        : last === undefined
          ? null
          : { provider: last.provider, id: last.model },
    level: levelChange?.type === 'thinking_level_change' ? levelOf(levelChange.thinkingLevel) : null,
    levels: null,
    lastResponse: last === undefined ? null : responseOf(last),
    context: last === undefined ? null : contextOf(last, compactedAfter),
    usage: session.usage,
    pier: null,
    settings:
      custom
        .filter((entry) => entry.customType === SETTINGS_ENTRY)
        .flatMap((entry) => Option.toArray(decodeSettings(entry.data)))
        .at(-1) ?? null,
    paid: new Set(responses.filter((message) => (message.usage?.cost.total ?? 0) > 0).map(refKey)),
    models: new Set(responses.map(refKey)),
    reported: null,
    touched: new Set([
      ...responses.flatMap((message) => editedPaths(message, cwd)),
      ...custom
        .filter((entry) => entry.customType === CHECKPOINT_ENTRY)
        .flatMap((entry) => Option.toArray(decodeCheckpoint(entry.data)))
        .flatMap((checkpoint) => checkpoint.paths),
    ]),
    widgets: new Map(),
    inTerminal: false,
    loading: null,
    agent:
      custom
        .filter((entry) => entry.customType === AGENT_ENTRY)
        .flatMap((entry) => Option.toArray(decodeAgentLink(entry.data)))
        .at(-1) ?? null,
    queued: false,
  }
}

/** What `get_session_stats` reported after a run. */
export type SessionStats = {
  readonly input: number
  readonly output: number
  readonly cost: number
  readonly contextPercent: number | null
}

export function withStats(thread: LiveThread, stats: SessionStats): LiveThread {
  return {
    ...thread,
    usage: { input: stats.input, output: stats.output, cost: stats.cost },
    reported: { contextPercent: stats.contextPercent },
  }
}

/** `provider/id`, the form pi's `--model` takes. */
export function refKey(ref: { readonly provider: string; readonly model: string } | ModelRef): string {
  return `${ref.provider}/${'model' in ref ? ref.model : ref.id}`
}

/** Folds one pi record into the thread. `now` is when the host read the record, in Unix milliseconds. */
export function applyRecord(thread: LiveThread, record: PiRecord, now: number): LiveThread {
  function updateCurrent(f: (turn: TurnState) => TurnState): LiveThread {
    const base = thread.current ?? newTurn(`t${now}`, null, now, thread.running)
    // A run that adds to a turn that had ended, such as a retry, opens it again.
    const open =
      thread.running && !base.running ? { ...base, running: true, aborted: false, exited: null, endedAt: null } : base
    const current = f(open)
    return { ...thread, current, turns: [...thread.settled, renderTurn(current)] }
  }

  function withPart(part: TurnPart): LiveThread {
    return updateCurrent((turn) => ({ ...turn, parts: [...turn.parts, part] }))
  }

  switch (record.type) {
    case 'agent_start':
      // The run opens a new turn with its prompt, or adds to the latest one when it has no prompt.
      return { ...thread, running: true, loading: null }
    case 'agent_settled':
      return {
        ...updateCurrent((turn) => ({ ...turn, running: false, aborted: record.aborted, endedAt: now, partial: null })),
        running: false,
        loading: null,
      }
    case 'message_start': {
      const message = record.message
      if (isUser(message)) {
        const previous = thread.current
        // A turn that already ended keeps the object it was rendered to, so patches leave it out.
        const ended =
          previous === null ? null : previous.running ? renderTurn(settleTurn(previous, now)) : thread.turns.at(-1)
        const settled = ended === null || ended === undefined ? thread.settled : [...thread.settled, ended]
        const steered = thread.running && previous?.parts.at(-1)?._tag === 'ToolResult'
        const current = newTurn(
          `t${message.timestamp}`,
          promptFor(thread.id, message, null, steered),
          message.timestamp,
          thread.running,
        )
        return { ...thread, settled, current, turns: [...settled, renderTurn(current)] }
      }
      return isAssistant(message) ? updateCurrent((turn) => ({ ...turn, partial: [] })) : thread
    }
    case 'message_end': {
      const message = record.message
      if (isAssistant(message)) {
        const next = updateCurrent((turn) => ({
          ...turn,
          partial: null,
          parts: [...turn.parts, { _tag: 'Assistant', message }],
        }))
        return {
          ...next,
          usage: addUsage(thread.usage, message.usage),
          paid: (message.usage?.cost.total ?? 0) > 0 ? new Set([...thread.paid, refKey(message)]) : thread.paid,
          models: thread.models.has(refKey(message)) ? thread.models : new Set([...thread.models, refKey(message)]),
          reported: null,
          lastResponse: responseOf(message),
          context: contextOf(message, false),
          touched: new Set([...thread.touched, ...editedPaths(message, thread.cwd)]),
        }
      }
      if (isToolResult(message)) {
        return { ...withPart({ _tag: 'ToolResult', message }), usage: addUsage(thread.usage, message.usage) }
      }
      return thread
    }
    case 'message_update': {
      const turn = thread.current ?? newTurn(`t${now}`, null, now, thread.running)
      const next = streamed(turn, record.assistantMessageEvent, now)
      return next === thread.current ? thread : updateCurrent(() => next)
    }
    case 'tool_execution_start': {
      const parent = record.parentToolCallId
      if (parent === undefined) {
        return updateCurrent((turn) => ({
          ...turn,
          toolStarts: new Map([...turn.toolStarts, [record.toolCallId, now]]),
        }))
      }
      return updateCurrent((turn) => {
        const calls = turn.scripts.get(parent)?.calls ?? []
        const call = { id: record.toolCallId, name: record.toolName, status: 'running' as const }
        return { ...turn, scripts: new Map([...turn.scripts, [parent, { calls: [...calls, call] }]]) }
      })
    }
    case 'tool_execution_update':
      return record.parentToolCallId !== undefined
        ? thread
        : updateCurrent((turn) => ({
            ...turn,
            toolOutput: new Map([...turn.toolOutput, [record.toolCallId, tail(textOf(record.partialResult.content))]]),
          }))
    case 'tool_execution_end': {
      const parent = record.parentToolCallId
      if (parent !== undefined) {
        return updateCurrent((turn) => {
          const progress = turn.scripts.get(parent)
          if (progress === undefined) return turn
          const status = record.isError ? ('failed' as const) : ('done' as const)
          const calls = progress.calls.map((call) => (call.id === record.toolCallId ? { ...call, status } : call))
          return { ...turn, scripts: new Map([...turn.scripts, [parent, { calls }]]) }
        })
      }
      const durationMs = record.durationMs
      return durationMs === undefined
        ? thread
        : updateCurrent((turn) => ({
            ...turn,
            toolDurations: new Map([...turn.toolDurations, [record.toolCallId, durationMs]]),
          }))
    }
    case 'queue_update':
      return { ...thread, queue: { steering: record.steering, followUp: record.followUp } }
    case 'session_info_changed':
      return { ...thread, name: record.name ?? null }
    case 'thinking_level_changed':
      return { ...thread, level: levelOf(record.level) ?? thread.level }
    case 'compaction_end': {
      const result = record.result
      if (result === undefined) return thread
      return {
        ...withPart({ _tag: 'Compacted', id: `c${now}`, tokensBefore: result.tokensBefore }),
        usage: addUsage(thread.usage, result.usage),
        reported: null,
        context: thread.context === null ? null : { ...thread.context, tokens: null },
      }
    }
    case 'entry_appended':
      return applyCustom(thread, record.entry)
    case 'auto_retry_start':
      return updateCurrent((turn) => {
        const failed = turn.parts.findLast((part) => part._tag === 'Assistant')
        const retry: RetryPart = {
          _tag: 'Retry',
          id: `r${now}`,
          provider: failed?._tag === 'Assistant' ? failed.message.provider : (thread.selection?.provider ?? ''),
          error: record.errorMessage,
          attempt: record.attempt,
          maxAttempts: record.maxAttempts,
          at: now + record.delayMs,
          state: 'waiting',
        }
        // One row follows a run of attempts.
        const index = turn.parts.findLastIndex((part) => part._tag === 'Retry' && part.state === 'waiting')
        const last = turn.parts[index]
        return last?._tag !== 'Retry'
          ? { ...turn, parts: [...turn.parts, retry] }
          : { ...turn, parts: turn.parts.toSpliced(index, 1, { ...retry, id: last.id }) }
      })
    case 'auto_retry_end':
      return updateCurrent((turn) => {
        const index = turn.parts.findLastIndex((part) => part._tag === 'Retry')
        const part = turn.parts[index]
        if (part?._tag !== 'Retry') return turn
        const ended: RetryPart = { ...part, attempt: record.attempt, state: record.success ? 'answered' : 'failed' }
        return { ...turn, parts: turn.parts.toSpliced(index, 1, ended) }
      })
    case 'extension_ui_request':
      return applyUiRequest(thread, record)
    case 'response':
      return thread
  }
}

/**
 * pi exited: a run it left unfinished ends with what pi last wrote to stderr, and its dialogs, queued messages and
 * widgets went with it.
 */
export function piExited(thread: LiveThread, now: number, log: string): LiveThread {
  const current =
    thread.current?.running === true
      ? { ...thread.current, running: false, exited: log, endedAt: now, partial: null }
      : thread.current
  return {
    ...thread,
    running: false,
    asks: [],
    queue: { steering: [], followUp: [] },
    widgets: new Map(),
    loading: null,
    current,
    turns: current === null ? thread.turns : [...thread.settled, renderTurn(current)],
  }
}

export function removeAsk(thread: LiveThread, askId: string): LiveThread {
  return { ...thread, asks: thread.asks.filter((ask) => ask.id !== askId) }
}

export function statusOf(thread: LiveThread): ThreadStatus {
  if (thread.queued) return 'queued'
  if (thread.asks.length > 0) return 'needs-you'
  if (thread.running) return 'working'
  const last = thread.turns.at(-1)?.status
  return last === 'failed' || last === 'exited' ? 'failed' : 'done'
}

export function titleOf(name: string | null, turns: readonly Turn[]): string {
  if (name !== null && name.trim() !== '') return name
  const prompt = turns.find((turn) => turn.prompt.trim() !== '')?.prompt ?? ''
  const line = prompt.trim().split('\n')[0] ?? ''
  return line === '' ? 'New thread' : line.length > 80 ? `${line.slice(0, 79)}…` : line
}

/** Assigns session entry ids to the turns opened by user messages, in order, as `get_fork_messages` lists them. */
export function withEntryIds(thread: LiveThread, entryIds: readonly string[]): LiveThread {
  const prompted = thread.turns.flatMap((turn, index) =>
    turn.prompt !== '' || turn.attachments.length > 0 ? [index] : [],
  )
  if (prompted.length !== entryIds.length) return thread
  const ids = new Map(prompted.map((turnIndex, order) => [turnIndex, entryIds[order] ?? null]))
  const assign = (turn: Turn, index: number): Turn => {
    const entryId = ids.get(index) ?? null
    return turn.entryId === entryId || entryId === null ? turn : { ...turn, entryId }
  }
  const settled = thread.settled.map(assign)
  const turns = thread.turns.map(assign)
  const currentIndex = thread.settled.length
  const current =
    thread.current === null || thread.current.prompt === null
      ? thread.current
      : {
          ...thread.current,
          prompt: { ...thread.current.prompt, entryId: ids.get(currentIndex) ?? thread.current.prompt.entryId },
        }
  return settled.every((turn, index) => turn === thread.settled[index]) &&
    turns.every((turn, index) => turn === thread.turns[index])
    ? thread
    : { ...thread, settled, turns, current }
}

export function viewOf(thread: LiveThread, context: ViewContext): ThreadView {
  const permission = thread.pier?.permission ?? thread.settings?.permission ?? 'ask'
  const setting = thread.pier?.codemode.setting ?? thread.settings?.codemode ?? 'default'
  const effective =
    thread.pier?.codemode.effective ?? (setting === 'default' ? context.codemodeDefault : setting === 'on')
  const meta: ThreadMeta = {
    id: thread.id,
    title: titleOf(thread.name, thread.turns),
    cwd: thread.cwd,
    project: context.project,
    projectName: context.projectName,
    color: context.color,
    branch: context.branch,
    worktree: context.worktree,
    parent: context.parent,
    status: statusOf(thread),
    model: modelOf(thread, context.catalog),
    permission,
    codemode: { setting, effective },
    usage: {
      input: thread.usage.input,
      output: thread.usage.output,
      cost: thread.usage.cost,
      contextPercent: contextPercent(thread, context.catalog),
    },
    queue: thread.queue,
    asks: thread.asks,
    pinned: context.pinned,
    snoozedUntil: context.snoozedUntil,
    settled: context.settled,
    trust: context.trust,
    widgets: [...thread.widgets].map(([key, lines]) => ({ key, lines })),
    inTerminal: thread.inTerminal,
    loading: thread.loading,
  }
  return { meta, turns: thread.turns }
}

/** The model pill of a thread: the selection, and the model a router picked for the latest response. */
export function modelOf(thread: LiveThread, catalog: ViewContext['catalog']): ThreadModel {
  const selection = thread.selection
  const info = selection === null ? null : catalog(selection)
  const response = thread.lastResponse
  return {
    selected: selection === null ? null : { ref: selection, name: info?.name ?? selection.id },
    level: thread.level,
    // A router's levels come from its rules, so its pill has no level menu.
    levels: info?.virtual === true ? [] : (thread.levels ?? info?.levels ?? []),
    routed:
      info?.virtual === true && response !== null
        ? { name: catalog(response.ref)?.name ?? response.ref.id, level: response.level }
        : null,
  }
}

/**
 * `next` with the nested values of its meta taken from `previous` wherever they are equal, since patches compare them by
 * reference.
 */
export function stableView(previous: ThreadView | null, next: ThreadView): ThreadView {
  if (previous === null) return next
  const keep = <A>(before: A, after: A): A => (JSON.stringify(before) === JSON.stringify(after) ? before : after)
  const meta: ThreadMeta = {
    ...next.meta,
    parent: keep(previous.meta.parent, next.meta.parent),
    model: keep(previous.meta.model, next.meta.model),
    codemode: keep(previous.meta.codemode, next.meta.codemode),
    usage: keep(previous.meta.usage, next.meta.usage),
    queue: keep(previous.meta.queue, next.meta.queue),
    asks: keep(previous.meta.asks, next.meta.asks),
    widgets: keep(previous.meta.widgets, next.meta.widgets),
    loading: keep(previous.meta.loading, next.meta.loading),
  }
  return { meta, turns: next.turns }
}

export const decodeLevel = Schema.decodeUnknownOption(ThinkingLevelSchema)

export function levelOf(value: string): ThinkingLevel | null {
  return Option.getOrNull(decodeLevel(value))
}

const ASK_KINDS = ['select', 'confirm', 'input', 'editor'] as const

const decodeSettings = Schema.decodeUnknownOption(SettingsDataSchema)
const decodePermissionData = Schema.decodeUnknownOption(PermissionData)
const decodeCheckpoint = Schema.decodeUnknownOption(CheckpointData)
const decodeStatus = Schema.decodeUnknownOption(Schema.fromJsonString(PierStatusSchema))
const decodeLoad = Schema.decodeUnknownOption(Schema.fromJsonString(ModelLoadSchema))
const decodePermissionRequest = Schema.decodeUnknownOption(Schema.fromJsonString(PermissionRequest))
const decodePathArg = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }))

function promptFor(threadId: string, message: UserMessage, entryId: string | null, steered: boolean): Prompt {
  const { text, attachments } = promptOf(message.content, threadId)
  return { entryId, text, attachments, steered }
}

function responseOf(message: AssistantMessage): LiveThread['lastResponse'] {
  return { ref: { provider: message.provider, id: message.model }, level: levelOf(message.thinkingLevel ?? '') }
}

function contextOf(message: AssistantMessage, compacted: boolean): LiveThread['context'] {
  const tokens = message.usage?.totalTokens ?? null
  return { ref: { provider: message.provider, id: message.model }, tokens: compacted ? null : tokens }
}

export function contextPercent(thread: LiveThread, catalog: ViewContext['catalog']): number | null {
  if (thread.reported !== null) return thread.reported.contextPercent
  const context = thread.context
  if (context === null || context.tokens === null) return null
  const window = catalog(context.ref)?.contextWindow ?? 0
  return window > 0 ? Math.round((context.tokens / window) * 1000) / 10 : null
}

function addUsage(total: UsageTotals, usage: AssistantMessage['usage'] | ToolResultMessage['usage']): UsageTotals {
  return usage === undefined
    ? total
    : { input: total.input + usage.input, output: total.output + usage.output, cost: total.cost + usage.cost.total }
}

/** Absolute paths of the files an assistant message's `edit` and `write` calls name. */
function editedPaths(message: AssistantMessage, cwd: string): readonly string[] {
  return message.content.flatMap((block) =>
    block.type === 'toolCall' && 'name' in block && (block.name === 'edit' || block.name === 'write')
      ? Option.toArray(decodePathArg('arguments' in block ? block.arguments : null)).map(({ path }) =>
          resolve(cwd, path),
        )
      : [],
  )
}

function customPart(entry: CustomEntry): Option.Option<TurnPart> {
  switch (entry.customType) {
    case PERMISSION_ENTRY:
      return Option.map(decodePermissionData(entry.data), (data) => ({ _tag: 'Permission', id: entry.id, ...data }))
    case CHECKPOINT_ENTRY:
      return Option.map(decodeCheckpoint(entry.data), (data) => ({
        _tag: 'Checkpoint',
        id: data.ref,
        files: data.files,
      }))
    default:
      return Option.none()
  }
}

function applyCustom(thread: LiveThread, entry: CustomEntry): LiveThread {
  if (entry.customType === AGENT_ENTRY) {
    return Option.match(decodeAgentLink(entry.data), {
      onNone: () => thread,
      onSome: (agent) => ({ ...thread, agent }),
    })
  }
  if (entry.customType === SETTINGS_ENTRY) {
    return Option.match(decodeSettings(entry.data), {
      onNone: () => thread,
      onSome: (settings) => ({ ...thread, settings }),
    })
  }
  const part = customPart(entry)
  if (Option.isNone(part)) return thread
  const updated = { ...thread, ...updateTurn(thread, part.value) }
  const checkpoint = Option.getOrNull(decodeCheckpoint(entry.data))
  return entry.customType === CHECKPOINT_ENTRY && checkpoint !== null
    ? { ...updated, touched: new Set([...thread.touched, ...checkpoint.paths]) }
    : updated

  function updateTurn(current: LiveThread, added: TurnPart): Pick<LiveThread, 'current' | 'turns'> {
    const turn = current.current ?? newTurn(`t${entry.id}`, null, 0, current.running)
    const next = { ...turn, parts: [...turn.parts, added] }
    return { current: next, turns: [...current.settled, renderTurn(next)] }
  }
}

function applyUiRequest(thread: LiveThread, record: Extract<PiRecord, { type: 'extension_ui_request' }>): LiveThread {
  if (record.method === 'setWidget') {
    const key = record.widgetKey
    if (key === undefined) return thread
    const lines = record.widgetLines
    return {
      ...thread,
      widgets:
        lines === undefined || lines.length === 0
          ? new Map([...thread.widgets].filter(([other]) => other !== key))
          : new Map([...thread.widgets, [key, lines]]),
    }
  }
  if (record.method === 'setStatus' && record.statusKey === LOADING_KEY) {
    const text = record.statusText
    return { ...thread, loading: text === undefined ? null : Option.getOrNull(decodeLoad(text)) }
  }
  if (record.method === 'setStatus') {
    if (record.statusKey !== STATUS_KEY || record.statusText === undefined) return thread
    return Option.match(decodeStatus(record.statusText), {
      onNone: () => thread,
      onSome: (pier) => ({ ...thread, pier }),
    })
  }
  const kind = ASK_KINDS.find((candidate) => candidate === record.method)
  if (kind === undefined) return thread
  const title = record.title ?? ''
  const permission =
    kind === 'select' && title.startsWith(`${PERMISSION_TITLE} `)
      ? decodePermissionRequest(title.slice(PERMISSION_TITLE.length + 1))
      : Option.none()
  const ask: Ask = Option.match(permission, {
    onSome: (request) => ({
      _tag: 'Permission',
      id: record.id,
      title: request.title,
      subjects: request.subjects,
      batch: request.batch,
    }),
    onNone: () => ({
      _tag: 'Dialog',
      id: record.id,
      kind,
      title,
      message: record.message ?? null,
      options: record.options ?? [],
      placeholder: record.placeholder ?? null,
      prefill: record.prefill ?? null,
    }),
  })
  return { ...thread, asks: [...thread.asks, ask] }
}

/** Folds one streaming event of the assistant message into the turn; returns the same turn when nothing shows. */
function streamed(turn: TurnState, event: AssistantEvent, now: number): TurnState {
  function withBlock(index: number, block: PartialBlock): TurnState {
    return { ...turn, partial: (turn.partial ?? []).toSpliced(index, 1, block) }
  }

  const block = turn.partial?.[event.contentIndex]
  switch (event.type) {
    case 'thinking_start':
      return withBlock(event.contentIndex, { _tag: 'Thinking', text: '', startedAt: now })
    case 'text_start':
      return withBlock(event.contentIndex, { _tag: 'Text', text: '' })
    case 'toolcall_start':
      return withBlock(event.contentIndex, {
        _tag: 'ToolCall',
        id: event.id,
        name: event.toolName,
        args: {},
        json: '',
        complete: false,
      })
    case 'toolcall_end':
      return withBlock(event.contentIndex, {
        _tag: 'ToolCall',
        id: event.toolCall.id,
        name: event.toolCall.name,
        args: event.toolCall.arguments,
        json: block?._tag === 'ToolCall' ? block.json : '',
        complete: true,
      })
    case 'toolcall_delta':
      // Only a codemode script is shown while pi writes it.
      return block?._tag === 'ToolCall' && block.name === 'codemode'
        ? withBlock(event.contentIndex, { ...block, json: block.json + event.delta })
        : turn
    case 'thinking_delta':
    case 'text_delta':
      return block === undefined || block._tag === 'ToolCall'
        ? turn
        : withBlock(event.contentIndex, { ...block, text: block.text + event.delta })
    case 'thinking_end': {
      if (block?._tag !== 'Thinking') return turn
      const key = `${turn.parts.length}:${event.contentIndex}`
      return { ...turn, thoughtDurations: new Map([...turn.thoughtDurations, [key, now - block.startedAt]]) }
    }
    case 'text_end':
      return turn
  }
}

function settleTurn(turn: TurnState, now: number): TurnState {
  return turn.running ? { ...turn, running: false, endedAt: now, partial: null } : turn
}
