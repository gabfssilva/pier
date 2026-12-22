import { createHash } from 'node:crypto'
import { basename, extname } from 'node:path'
import type {
  AttachmentRef,
  EditCount,
  PermissionDecision,
  Script,
  Step,
  ToolStatus,
  Turn,
  TurnStatus,
} from '@pier/protocol'
import { SHOW_TOOL, View } from '@pier/protocol'
import { Option, Schema } from 'effect'
import { TITLE_TOOL } from '../pi/pier.ts'
import type { AssistantMessage, ImageBlock, ToolCallBlock, ToolResultMessage, UserContent } from '../pi/wire.ts'
import { isImage, isText, isThinking, isToolCall } from '../pi/wire.ts'

/** What pi produced after a user message, in order. */
export type TurnPart =
  | { readonly _tag: 'Assistant'; readonly message: AssistantMessage }
  | { readonly _tag: 'ToolResult'; readonly message: ToolResultMessage }
  | { readonly _tag: 'Compacted'; readonly id: string; readonly tokensBefore: number }
  | {
      readonly _tag: 'Permission'
      readonly id: string
      readonly decision: PermissionDecision
      readonly subjects: readonly string[]
      readonly at: number
    }
  /** `id` is the checkpoint's git ref. */
  | { readonly _tag: 'Checkpoint'; readonly id: string; readonly files: number }
  | RetryPart

/** pi's automatic retries of a failed response, one part for a run of attempts. */
export type RetryPart = Extract<Step, { readonly _tag: 'Retry' }>

/** A content block of the assistant message that is still streaming. */
export type PartialBlock =
  | { readonly _tag: 'Text'; readonly text: string }
  | { readonly _tag: 'Thinking'; readonly text: string; readonly startedAt: number }
  /** `json` is the arguments as streamed so far; `args` are set once the call is complete. */
  | {
      readonly _tag: 'ToolCall'
      readonly id: string
      readonly name: string
      readonly args: Arguments
      readonly json: string
      readonly complete: boolean
    }

type Arguments = Readonly<Record<string, unknown>>

/** A call the timeline shows: the call that titles the thread is not part of the work. */
function isWorkCall(block: unknown): block is ToolCallBlock {
  return isToolCall(block) && block.name !== TITLE_TOOL
}

/** The user message that opened a turn. */
export type Prompt = {
  readonly entryId: string | null
  readonly text: string
  readonly attachments: readonly AttachmentRef[]
  readonly steered: boolean
}

/** The calls a running codemode script made, in the order they started. */
export type ScriptProgress = {
  readonly calls: readonly { readonly id: string; readonly name: string; readonly status: ToolStatus }[]
}

export type TurnState = {
  readonly id: string
  /** Null for what came before the first user message. */
  readonly prompt: Prompt | null
  readonly startedAt: number
  readonly parts: readonly TurnPart[]
  /** Blocks of the streaming assistant message by content index; null when no message streams. */
  readonly partial: readonly (PartialBlock | undefined)[] | null
  readonly running: boolean
  readonly aborted: boolean
  /** What pi last wrote to stderr when it exited during the turn; null while pi did not exit. */
  readonly exited: string | null
  readonly endedAt: number | null
  /** Measured live; history falls back to message timestamps. */
  readonly toolStarts: ReadonlyMap<string, number>
  readonly toolDurations: ReadonlyMap<string, number>
  readonly toolOutput: ReadonlyMap<string, string>
  /** Keyed by `partIndex:contentIndex`. */
  readonly thoughtDurations: ReadonlyMap<string, number>
  /** Live progress of codemode calls, by the codemode call's id. */
  readonly scripts: ReadonlyMap<string, ScriptProgress>
}

export const OUTPUT_LIMIT = 4000

export function newTurn(id: string, prompt: Prompt | null, startedAt: number, running: boolean): TurnState {
  return {
    id,
    prompt,
    startedAt,
    parts: [],
    partial: null,
    running,
    aborted: false,
    exited: null,
    endedAt: null,
    toolStarts: new Map(),
    toolDurations: new Map(),
    toolOutput: new Map(),
    thoughtDurations: new Map(),
    scripts: new Map(),
  }
}

export function renderTurn(state: TurnState): Turn {
  const results = new Map(
    state.parts.flatMap((part) =>
      part._tag === 'ToolResult' ? [[part.message.toolCallId, part.message] as const] : [],
    ),
  )
  const assistants = state.parts.flatMap((part) => (part._tag === 'Assistant' ? [part.message] : []))
  const last = assistants.at(-1)

  function toolStep(
    id: string,
    name: string,
    args: Arguments,
    messageEnd: number | null,
    callEnd: number | null,
    streamed: { readonly json: string; readonly complete: boolean } | null = null,
  ): Step {
    const result = results.get(id)
    const estimated = result !== undefined && callEnd !== null ? result.timestamp - callEnd : null
    const status = result !== undefined ? (result.isError ? 'failed' : 'done') : state.running ? 'running' : 'failed'
    const writing = streamed !== null && !streamed.complete
    const output = result !== undefined ? textOf(result.content) : (state.toolOutput.get(id) ?? '')
    return {
      _tag: 'Tool',
      id,
      name,
      summary: writing ? '' : summarize(args),
      status,
      startedAt: state.toolStarts.get(id) ?? messageEnd,
      durationMs: state.toolDurations.get(id) ?? (estimated !== null && estimated >= 0 ? estimated : null),
      output: tail(output),
      edit: editOf(name, args, result),
      script:
        name === 'codemode'
          ? scriptOf(
              writing ? (partialString(streamed?.json ?? '', 'code') ?? '') : codeOf(args),
              writing,
              result,
              state.scripts.get(id),
              state.running,
            )
          : null,
      view: name === SHOW_TOOL && !writing ? Option.getOrNull(decodeView(args)) : null,
    }
  }

  /** The steps of one assistant message; `permissions` go before its first tool call, which they allowed. */
  function messageSteps(
    message: AssistantMessage,
    partIndex: number,
    permissions: readonly Step[],
  ): { steps: readonly Step[]; text: string } {
    // From history, a call's duration is its result's time minus the end of the message that made it. That holds for
    // one call; parallel calls finish together and would all show the slowest one, so they get no duration.
    const calls = message.content.filter(isWorkCall).length
    const messageEnd = message.durationMs === undefined ? null : message.timestamp + message.durationMs
    const callEnd = calls === 1 ? messageEnd : null
    const final = calls === 0
    const firstCall = message.content.findIndex(isWorkCall)
    const steps = message.content.flatMap((block, contentIndex): readonly Step[] => {
      const before = contentIndex === firstCall ? permissions : []
      if (isThinking(block) && block.thinking.trim() !== '') {
        const id = `${state.id}:${partIndex}:${contentIndex}`
        const durationMs = state.thoughtDurations.get(`${partIndex}:${contentIndex}`) ?? null
        return [{ _tag: 'Thought', id, text: block.thinking, durationMs, streaming: false }]
      }
      if (isWorkCall(block)) return [...before, toolStep(block.id, block.name, block.arguments, messageEnd, callEnd)]
      if (isText(block) && !final && block.text.trim() !== '') {
        return [{ _tag: 'Note', id: `${state.id}:${partIndex}:${contentIndex}`, text: block.text }]
      }
      return []
    })
    const text = final
      ? message.content
          .filter(isText)
          .map((block) => block.text)
          .join('\n\n')
      : ''
    return { steps: firstCall === -1 ? [...steps, ...permissions] : steps, text }
  }

  function partialSteps(blocks: readonly (PartialBlock | undefined)[]): { steps: readonly Step[]; text: string } {
    const partIndex = state.parts.length
    const calling = blocks.some((block) => block?._tag === 'ToolCall' && block.name !== TITLE_TOOL)
    const steps = blocks.flatMap((block, contentIndex): readonly Step[] => {
      const id = `${state.id}:${partIndex}:${contentIndex}`
      switch (block?._tag) {
        case 'Thinking': {
          const durationMs = state.thoughtDurations.get(`${partIndex}:${contentIndex}`) ?? null
          return [{ _tag: 'Thought', id, text: block.text, durationMs, streaming: durationMs === null }]
        }
        case 'ToolCall':
          return block.name === TITLE_TOOL ? [] : [toolStep(block.id, block.name, block.args, null, null, block)]
        case 'Text':
          return calling && block.text.trim() !== '' ? [{ _tag: 'Note', id, text: block.text }] : []
        case undefined:
          return []
      }
    })
    const text = calling ? '' : blocks.flatMap((block) => (block?._tag === 'Text' ? [block.text] : [])).join('\n\n')
    return { steps, text }
  }

  // A permission entry follows the assistant message whose calls it allowed; it is shown with that message.
  const owners = state.parts.map((_, index) =>
    state.parts.slice(0, index + 1).findLastIndex((part) => part._tag === 'Assistant'),
  )
  const permissions = Map.groupBy(
    state.parts.flatMap((part, index) =>
      part._tag === 'Permission' ? [{ owner: owners[index] ?? -1, step: permissionStep(part) }] : [],
    ),
    (item) => item.owner,
  )

  const rendered = state.parts.map((part, partIndex): { steps: readonly Step[]; text: string } => {
    switch (part._tag) {
      case 'Assistant':
        return messageSteps(
          part.message,
          partIndex,
          (permissions.get(partIndex) ?? []).map((item) => item.step),
        )
      case 'ToolResult':
        return { steps: [], text: '' }
      case 'Permission':
        // Shown with its message; one with no message before it stands on its own.
        return { steps: owners[partIndex] === -1 ? [permissionStep(part)] : [], text: '' }
      case 'Compacted':
        return { steps: [{ _tag: 'Compacted', id: part.id, tokensBefore: part.tokensBefore }], text: '' }
      case 'Checkpoint':
        return { steps: [{ _tag: 'Checkpoint', id: part.id, files: part.files }], text: '' }
      case 'Retry':
        return { steps: [part], text: '' }
    }
  })
  const streaming = state.partial === null ? { steps: [], text: '' } : partialSteps(state.partial)
  // The latest final message is the answer; an earlier one stays visible as a note where it was written.
  const answerIndex = streaming.text.trim() !== '' ? -1 : rendered.findLastIndex((part) => part.text.trim() !== '')
  const steps = rendered.flatMap((part, partIndex) =>
    part.text.trim() === '' || partIndex === answerIndex
      ? part.steps
      : [...part.steps, { _tag: 'Note' as const, id: `${state.id}:${partIndex}:answer`, text: part.text }],
  )
  const answer = answerIndex === -1 ? streaming.text : (rendered[answerIndex]?.text ?? '')

  return {
    id: state.id,
    entryId: state.prompt?.entryId ?? null,
    prompt: state.prompt?.text ?? '',
    attachments: state.prompt?.attachments ?? [],
    steered: state.prompt?.steered ?? false,
    steps: [...steps, ...streaming.steps],
    answer,
    status: statusOf(state, last),
    error: state.exited ?? (last?.stopReason === 'error' ? (last.errorMessage ?? 'pi stopped with an error') : null),
    model: last?.model ?? null,
    provider: last?.provider ?? null,
    startedAt: state.startedAt,
    durationMs: state.running || state.endedAt === null ? null : Math.max(0, state.endedAt - state.startedAt),
  }
}

/** The argument that says what a tool call did, on one line. */
export function summarize(args: Arguments): string {
  const preferred = ['command', 'path', 'file_path', 'pattern', 'query', 'url'].map((key) => args[key])
  const value = [...preferred, ...Object.values(args)].find((candidate) => typeof candidate === 'string')
  const line = typeof value === 'string' ? (value.split('\n')[0] ?? '') : ''
  return line.length > 200 ? `${line.slice(0, 199)}…` : line
}

export function textOf(content: readonly { readonly type: string }[]): string {
  return content
    .filter(isText)
    .map((block) => block.text)
    .join('\n')
}

export function tail(text: string): string {
  return text.length > OUTPUT_LIMIT ? `…${text.slice(-OUTPUT_LIMIT)}` : text
}

/**
 * The prompt of a user message: its text without the list of attached files pier appends, the files of that list,
 * and its images, which the host serves at `/attachments/<thread id>/<key>`.
 */
export function promptOf(
  content: UserContent,
  threadId: string,
): { readonly text: string; readonly attachments: readonly AttachmentRef[] } {
  const text = typeof content === 'string' ? content : textOf(content)
  const images = typeof content === 'string' ? [] : content.filter(isImage)
  const marker = text.lastIndexOf(ATTACHED_FILES)
  const listed = marker === -1 ? [] : text.slice(marker + ATTACHED_FILES.length).split('\n')
  const files = listed.every((line) => line.startsWith('- ')) ? listed.map((line) => line.slice(2)) : []
  const fileRefs = files.map((path): AttachmentRef => ({ name: basename(path), mimeType: mimeOf(path), url: null }))
  const imageRefs = images.map(
    (image, index): AttachmentRef => ({
      name: `image-${index + 1}.${image.mimeType.split('/')[1] ?? 'png'}`,
      mimeType: image.mimeType,
      url: `/attachments/${threadId}/${imageKey(image)}`,
    }),
  )
  return {
    text: files.length > 0 && marker !== -1 ? text.slice(0, marker) : text,
    attachments: [...imageRefs, ...fileRefs],
  }
}

/** Appends the paths of attached files to a message, in the form `promptOf` reads back. */
export function withAttachedFiles(text: string, paths: readonly string[]): string {
  return paths.length === 0 ? text : `${text}${ATTACHED_FILES}${paths.map((path) => `- ${path}`).join('\n')}`
}

/** The content address of an image, which names it in the host's attachment store. */
export function imageKey(image: ImageBlock): string {
  return createHash('sha256').update(image.data).digest('hex').slice(0, 32)
}

export function extensionOf(mimeType: string): string {
  return Object.entries(MIME_TYPES).find(([, type]) => type === mimeType)?.[0] ?? 'bin'
}

export function mimeOf(path: string): string {
  const extension = extname(path).slice(1).toLowerCase()
  return Object.entries(MIME_TYPES).find(([candidate]) => candidate === extension)?.[1] ?? 'application/octet-stream'
}

const ATTACHED_FILES = '\n\nAttached files:\n'

const MIME_TYPES = {
  png: 'image/png',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  pdf: 'application/pdf',
  txt: 'text/plain',
  md: 'text/markdown',
  json: 'application/json',
  csv: 'text/csv',
  html: 'text/html',
  zip: 'application/zip',
} as const satisfies Record<string, string>

function permissionStep(part: Extract<TurnPart, { _tag: 'Permission' }>): Step {
  return { _tag: 'Permission', id: part.id, decision: part.decision, subjects: part.subjects, at: part.at }
}

const decodePatch = Schema.decodeUnknownOption(Schema.Struct({ patch: Schema.String }))
const decodePathArg = Schema.decodeUnknownOption(Schema.Struct({ path: Schema.String }))
const decodeEdits = Schema.decodeUnknownOption(
  Schema.Struct({ edits: Schema.Array(Schema.Struct({ oldText: Schema.String, newText: Schema.String })) }),
)
const decodeContent = Schema.decodeUnknownOption(Schema.Struct({ content: Schema.String }))
const decodeCode = Schema.decodeUnknownOption(Schema.Struct({ code: Schema.String }))
const decodeView = Schema.decodeUnknownOption(View)

/** Lines an `edit` or `write` call added and removed: from pi's patch once it ran, else from its arguments. */
function editOf(name: string, args: Arguments, result: ToolResultMessage | undefined): EditCount | null {
  if (name !== 'edit' && name !== 'write') return null
  const path = decodePathArg(args)
  if (Option.isNone(path)) return null
  const patch = decodePatch(result?.details)
  if (Option.isSome(patch)) {
    const lines = patch.value.patch.split('\n')
    const added = lines.filter((line) => line.startsWith('+') && !line.startsWith('+++')).length
    const removed = lines.filter((line) => line.startsWith('-') && !line.startsWith('---')).length
    return { path: path.value.path, added, removed }
  }
  if (name === 'write') {
    const content = decodeContent(args)
    return {
      path: path.value.path,
      added: Option.match(content, { onNone: () => 0, onSome: (c) => lineCount(c.content) }),
      removed: 0,
    }
  }
  const edits = Option.getOrElse(
    Option.map(decodeEdits(args), (value) => value.edits),
    () => [],
  )
  return {
    path: path.value.path,
    added: edits.reduce((sum, edit) => sum + lineCount(edit.newText), 0),
    removed: edits.reduce((sum, edit) => sum + lineCount(edit.oldText), 0),
  }
}

function codeOf(args: Arguments): string {
  return Option.match(decodeCode(args), { onNone: () => '', onSome: (value) => value.code })
}

/** The calls of a codemode script: as pi recorded them on its result once it ended, else as they ran. */
function scriptOf(
  code: string,
  writing: boolean,
  result: ToolResultMessage | undefined,
  progress: ScriptProgress | undefined,
  turnRunning: boolean,
): Script {
  const recorded = result?.nestedCalls?.calls
  const calls =
    recorded === undefined
      ? (progress?.calls ?? []).map((call) => ({
          id: call.id,
          name: call.name,
          // A call still running when the turn ended was cut off.
          status: call.status === 'running' && !turnRunning ? ('failed' as const) : call.status,
        }))
      : recorded.map((call) => ({
          id: call.id,
          name: call.name,
          status: call.status === 'ok' ? ('done' as const) : ('failed' as const),
        }))
  return {
    code,
    writing,
    calls,
    returnedBytes: result === undefined ? null : new TextEncoder().encode(textOf(result.content)).length,
  }
}

const decodeJsonString = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.String))

/** The value of the string field `key` in JSON that may stop anywhere, as far as it goes. */
export function partialString(json: string, key: string): string | null {
  const start = new RegExp(`"${key}"\\s*:\\s*"`).exec(json)
  if (start === null) return null
  // Up to the closing quote, without an escape the stream cut in half.
  const body = /^(?:[^"\\]|\\.)*/.exec(json.slice(start.index + start[0].length))?.[0] ?? ''
  const whole = body.replace(/\\u[0-9a-fA-F]{0,3}$/, '')
  return Option.getOrElse(decodeJsonString(`"${whole}"`), () => '')
}

function lineCount(text: string): number {
  return text === '' ? 0 : text.replace(/\n$/, '').split('\n').length
}

function statusOf(state: TurnState, last: AssistantMessage | undefined): TurnStatus {
  if (state.running) return 'working'
  if (state.exited !== null) return 'exited'
  if (state.aborted || last?.stopReason === 'aborted') return 'aborted'
  if (last?.stopReason === 'error') return 'failed'
  return 'done'
}
