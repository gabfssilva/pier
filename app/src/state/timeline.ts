import type { Script, Step, ToolStatus } from '@pier/protocol'
import { formatBytes, formatDuration, formatTokens } from './format.ts'

export type ThoughtStep = Extract<Step, { readonly _tag: 'Thought' }>
export type ToolStep = Extract<Step, { readonly _tag: 'Tool' }>
export type PermissionStep = Extract<Step, { readonly _tag: 'Permission' }>
export type CheckpointStep = Extract<Step, { readonly _tag: 'Checkpoint' }>
export type CompactedStep = Extract<Step, { readonly _tag: 'Compacted' }>
export type RetryStep = Extract<Step, { readonly _tag: 'Retry' }>
/** The steps a WorkLine shows: everything but answered approvals, which leave no line. */
export type WorkInput = Exclude<Step, PermissionStep>

/** One step of a WorkLine. Consecutive ordinary calls are one step, and so are consecutive edits. */
export type WorkStep =
  | { readonly _tag: 'Thought'; readonly id: string; readonly step: ThoughtStep }
  | { readonly _tag: 'Tools'; readonly id: string; readonly calls: readonly ToolStep[] }
  | { readonly _tag: 'Edits'; readonly id: string; readonly calls: readonly ToolStep[] }
  | { readonly _tag: 'Codemode'; readonly id: string; readonly call: ToolStep }
  | { readonly _tag: 'Checkpoint'; readonly id: string; readonly step: CheckpointStep }
  | { readonly _tag: 'Compacted'; readonly id: string; readonly step: CompactedStep }
  | { readonly _tag: 'Retry'; readonly id: string; readonly step: RetryStep }

/** A turn reads as timelines of work broken by prose: pi's notes between tool runs end one timeline and start the next. */
export type Segment =
  | { readonly _tag: 'Work'; readonly id: string; readonly steps: readonly WorkStep[] }
  | { readonly _tag: 'Prose'; readonly id: string; readonly text: string }

type Item = WorkStep | { readonly _tag: 'Prose'; readonly id: string; readonly text: string }

export function segmentSteps(steps: readonly WorkInput[]): readonly Segment[] {
  return group(steps.map(item).reduce<readonly Item[]>(merge, []))
}

function item(step: WorkInput): Item {
  switch (step._tag) {
    case 'Tool':
      if (step.script !== null) return { _tag: 'Codemode', id: step.id, call: step }
      return step.edit === null
        ? { _tag: 'Tools', id: step.id, calls: [step] }
        : { _tag: 'Edits', id: step.id, calls: [step] }
    case 'Note':
      return { _tag: 'Prose', id: step.id, text: step.text }
    case 'Thought':
      return { _tag: 'Thought', id: step.id, step }
    case 'Checkpoint':
      return { _tag: 'Checkpoint', id: step.id, step }
    case 'Compacted':
      return { _tag: 'Compacted', id: step.id, step }
    case 'Retry':
      return { _tag: 'Retry', id: step.id, step }
  }
}

function merge(items: readonly Item[], next: Item): readonly Item[] {
  const last = items.at(-1)
  if (last !== undefined && (next._tag === 'Tools' || next._tag === 'Edits') && last._tag === next._tag) {
    return [...items.slice(0, -1), { ...last, calls: [...last.calls, ...next.calls] }]
  }
  return [...items, next]
}

/** Each run of work between two notes is one timeline. */
function group(items: readonly Item[]): readonly Segment[] {
  return items.flatMap((next, index): readonly Segment[] => {
    if (next._tag === 'Prose') return [next]
    const previous = items[index - 1]
    if (previous !== undefined && previous._tag !== 'Prose') return []
    const end = items.findIndex((later, at) => at > index && later._tag === 'Prose')
    return [{ _tag: 'Work', id: next.id, steps: items.slice(index, end === -1 ? undefined : end).filter(isWork) }]
  })
}

function isWork(item: Item): item is WorkStep {
  return item._tag !== 'Prose'
}

export type StepState = 'working' | 'done' | 'failed'

/** What a step's node shows. A thought is working only while its turn is. */
export function stepState(step: WorkStep, turnWorking: boolean): StepState {
  switch (step._tag) {
    case 'Thought':
      return step.step.streaming && turnWorking ? 'working' : 'done'
    case 'Tools':
    case 'Edits':
      return callsState(step.calls)
    case 'Codemode':
      return callsState([step.call])
    case 'Checkpoint':
    case 'Compacted':
      return 'done'
    case 'Retry':
      return step.step.state === 'waiting' ? 'working' : step.step.state === 'answered' ? 'done' : 'failed'
  }
}

function callsState(calls: readonly ToolStep[]): StepState {
  if (calls.some((call) => call.status === 'running')) return 'working'
  return calls.some((call) => call.status === 'failed') ? 'failed' : 'done'
}

/** The step is open on its own: a running run of calls or a running script. Everything else waits for a click. */
export function opensByItself(step: WorkStep, state: StepState): boolean {
  return state === 'working' && (step._tag === 'Tools' || step._tag === 'Codemode')
}

/** How long a call has taken; a running call counts whole seconds up to `now`. Null when the session does not say. */
export function callDuration(call: ToolStep, now: number | null): number | null {
  if (call.durationMs !== null) return call.durationMs
  if (call.status !== 'running' || call.startedAt === null || now === null) return null
  return Math.max(0, Math.floor((now - call.startedAt) / 1000) * 1000)
}

/** What a folded run of work says beside Reasoning: how many tools it called and how long it took. */
export function reasoningSummary(steps: readonly WorkStep[], now: number | null): string {
  const calls = reasoningCalls(steps)
  const thinking = steps.reduce((sum, step) => sum + (step._tag === 'Thought' ? (step.step.durationMs ?? 0) : 0), 0)
  const total = calls.reduce((sum, call) => sum + (callDuration(call, now) ?? 0), thinking)
  return [calls.length === 0 ? null : plural(calls.length, 'tool call'), total > 0 ? formatDuration(total) : null]
    .filter((part) => part !== null)
    .join(' · ')
}

/** Every tool call in a run of work; a script counts as one call. */
export function reasoningCalls(steps: readonly WorkStep[]): readonly ToolStep[] {
  return steps.flatMap((step) => {
    switch (step._tag) {
      case 'Tools':
      case 'Edits':
        return step.calls
      case 'Codemode':
        return [step.call]
      case 'Thought':
      case 'Checkpoint':
      case 'Compacted':
      case 'Retry':
        return []
    }
  })
}

export function totalDuration(calls: readonly ToolStep[], now: number | null): string | null {
  const total = calls.reduce((sum, call) => sum + (callDuration(call, now) ?? 0), 0)
  return total > 0 ? formatDuration(total) : null
}

/** Each file a run of edits touched, with the lines added and removed across its calls, in first-touch order. */
export function editedFiles(
  calls: readonly ToolStep[],
): readonly { readonly path: string; readonly added: number; readonly removed: number }[] {
  const edits = calls.flatMap((call) => (call.edit === null ? [] : [call.edit]))
  const paths = [...new Set(edits.map((edit) => edit.path))]
  return paths.map((path) => {
    const mine = edits.filter((edit) => edit.path === path)
    return {
      path,
      added: mine.reduce((sum, edit) => sum + edit.added, 0),
      removed: mine.reduce((sum, edit) => sum + edit.removed, 0),
    }
  })
}

export function plural(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? '' : 's'}`
}

/** The line of a step that is not a script: what it is doing, or what it did. */
export function stepLabel(step: Exclude<WorkStep, { readonly _tag: 'Codemode' | 'Retry' }>, state: StepState): string {
  switch (step._tag) {
    case 'Thought':
      return state === 'working' ? 'Thinking' : 'Thought'
    case 'Tools': {
      if (state === 'working') return `Running ${plural(step.calls.length, 'tool')}`
      const failed = step.calls.filter((call) => call.status === 'failed').length
      const ran = `Ran ${plural(step.calls.length, 'tool')}`
      return failed === 0 ? ran : `${ran}, ${failed} failed`
    }
    case 'Edits': {
      const running = step.calls.find((call) => call.status === 'running')
      if (running?.edit != null) return `Editing ${running.edit.path}`
      if (running !== undefined) return `Editing ${running.summary}`
      return `Edited ${plural(editedFiles(step.calls).length, 'file')}`
    }
    case 'Checkpoint':
      return `Checkpoint · ${plural(step.step.files, 'file')}`
    case 'Compacted':
      return 'Compacted'
  }
}

/** A script's summary beside `codemode`: what it is doing, or the calls it made and what it returned once it ended. */
export function scriptSummary(call: ToolStep): string {
  const script = call.script
  if (script === null) return call.summary
  if (script.writing) return 'Writing script'
  if (call.status === 'running') return 'Running script'
  const rows = scriptRows(script)
  const calls =
    rows.length === 0 ? 'No tool calls' : rows.map((row) => plural(row.total, `${row.name} call`)).join(', ')
  return script.returnedBytes === null ? calls : `${calls}, returned ${formatBytes(script.returnedBytes)}`
}

/** The calls of a script by tool, in the order each tool was first called: a cell per call, and how many are done. */
export type ScriptRow = {
  readonly name: string
  readonly cells: readonly { readonly id: string; readonly status: ToolStatus }[]
  readonly done: number
  readonly total: number
}

export function scriptRows(script: Script): readonly ScriptRow[] {
  const names = [...new Set(script.calls.map((call) => call.name))]
  return names.map((name) => {
    const cells = script.calls.filter((call) => call.name === name)
    return { name, cells, done: cells.filter((cell) => cell.status !== 'running').length, total: cells.length }
  })
}

/** The quiet line under a script once it ended: what it returned to the model. */
export function scriptNote(call: ToolStep): string | null {
  const script = call.script
  if (script === null || call.status === 'running' || script.returnedBytes === null) return null
  return `Returned ${formatBytes(script.returnedBytes)} to the model`
}

/** A line of a script as its card shows it: a long function folds into its first line and a count of the rest. */
export type CodeLine = {
  /** The line's number in the script, from 1. */
  readonly number: number
  readonly text: string
  readonly folded: number | null
  readonly close: string
}

const FOLD_FROM = 8

/** The lines of `code`, with each top-level function longer than a few lines folded. */
export function codeLines(code: string): readonly CodeLine[] {
  const lines = code.split('\n')
  const depths: number[] = []
  for (const line of lines) depths.push((depths.at(-1) ?? 0) + braces(line))
  return lines.flatMap((text, index): readonly CodeLine[] => {
    const before = depths[index - 1] ?? 0
    // A line inside a folded function is left out; the fold's own line says how many there were.
    const opener = lines.findLastIndex((_line, at) => at < index && foldable(lines, depths, at))
    if (opener !== -1 && closeOf(depths, opener) >= index) return []
    if (before === 0 && foldable(lines, depths, index)) {
      const close = closeOf(depths, index)
      const last = (lines[close] ?? '}').trim()
      return [{ number: index + 1, text: text.replace(/\{\s*$/, '{'), folded: close - index - 1, close: last }]
    }
    return [{ number: index + 1, text, folded: null, close: '' }]
  })
}

function foldable(lines: readonly string[], depths: readonly number[], index: number): boolean {
  const line = lines[index] ?? ''
  if ((depths[index - 1] ?? 0) !== 0 || !/\{\s*$/.test(line)) return false
  if (!/^\s*(export\s+)?(async\s+)?function\b|=>\s*\{\s*$/.test(line)) return false
  const close = closeOf(depths, index)
  return close !== -1 && close - index - 1 >= FOLD_FROM
}

/** The line where the block opened at `index` closes, or -1 while it is still open. */
function closeOf(depths: readonly number[], index: number): number {
  const start = depths[index - 1] ?? 0
  return depths.findIndex((depth, at) => at > index && depth <= start)
}

/** Braces a line opens minus those it closes, outside strings. */
function braces(line: string): number {
  const code = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '').replace(/\/\/.*$/, '')
  return (code.match(/\{/g)?.length ?? 0) - (code.match(/\}/g)?.length ?? 0)
}

/** What a retry row says: the error and the countdown, the attempt under way, or how the retries ended. */
export function retryLabel(step: RetryStep, provider: string, now: number): string {
  const status = /\b([45]\d\d)\b/.exec(step.error)?.[1] ?? shortError(step.error)
  switch (step.state) {
    case 'waiting': {
      const seconds = Math.ceil((step.at - now) / 1000)
      return seconds > 0
        ? `${provider} ${status}. Retry ${step.attempt} of ${step.maxAttempts} in ${seconds}s`
        : `Retrying, ${step.attempt} of ${step.maxAttempts}`
    }
    case 'answered':
      return `${provider} answered on retry ${step.attempt}`
    case 'failed':
      return `${provider} ${status}. Stopped after ${step.attempt} ${step.attempt === 1 ? 'retry' : 'retries'}`
  }
}

function shortError(error: string): string {
  const first = error.split(/[.\n]/)[0] ?? error
  return first.length > 60 ? `${first.slice(0, 59)}…` : first
}

export function compactedMeta(step: CompactedStep): string {
  return `${formatTokens(step.tokensBefore)} tokens`
}
