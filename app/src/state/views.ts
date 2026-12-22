import type { AppError, Step, ThreadId, Turn, View, ViewsError } from '@pier/protocol'
import { ASK_ANSWERED, ASK_CHOSE, ASK_SKIPPED, ASK_TOOL, SHOW_TOOL } from '@pier/protocol'
import { Cause, Option } from 'effect'
import { Atom } from 'effect/reactivity'
import type { RpcClientError } from 'effect/rpc/RpcClientError'
import { HostClient } from './HostClient.ts'
import { type Segment, segmentSteps, type ToolStep, type WorkInput } from './timeline.ts'

/** A turn as the thread reads it: timelines of work and prose, broken where pi showed a view and where the user answered a question. */
export type Part =
  | Segment
  | { readonly _tag: 'View'; readonly id: string; readonly key: string; readonly view: View }
  | { readonly _tag: 'Answered'; readonly id: string; readonly text: string }

/** A view of the thread at its latest: the step that first showed it, and what the latest call with its id showed. */
export type ThreadView = { readonly key: string; readonly first: string; readonly view: View }

/** The key a view goes by in its thread: the id pi gave it, or else its call's. */
export function viewKey(step: ToolStep): string {
  return step.view?.id ?? step.id
}

/** The views of a thread, in the order they first showed; a view shown again keeps its place and takes the new content. */
export function threadViews(turns: readonly Turn[]): readonly ThreadView[] {
  const shown = turns.flatMap((turn) => turn.steps.flatMap((step) => (isShown(step) ? [step] : [])))
  const latest = new Map(shown.map((step) => [viewKey(step), step.view] as const))
  return shown.flatMap((step, index): readonly ThreadView[] => {
    const key = viewKey(step)
    const view = latest.get(key)
    if (view == null || shown.findIndex((other) => viewKey(other) === key) !== index) return []
    return [{ key, first: step.id, view }]
  })
}

function isShown(step: Step): step is ToolStep & { readonly view: View } {
  return step._tag === 'Tool' && step.name === SHOW_TOOL && step.view !== null && step.status !== 'failed'
}

/**
 * The parts of a turn. A view shows where it first showed, with its latest content; views meant for Preview stay there.
 * Answered approvals leave no part: the calls they let run show in the work, and a denied call shows as failed.
 */
export function turnParts(steps: readonly Step[], views: readonly ThreadView[]): readonly Part[] {
  type Runs = { readonly parts: readonly Part[]; readonly run: readonly WorkInput[] }
  const runs = steps.filter(isWorkInput).reduce<Runs>(
    (acc, step) => {
      const part = partOf(step, views)
      if (part === 'work') return { parts: acc.parts, run: [...acc.run, step] }
      const flushed = [...acc.parts, ...segmentSteps(acc.run)]
      return { parts: part === null ? flushed : [...flushed, part], run: [] }
    },
    { parts: [], run: [] },
  )
  return [...runs.parts, ...segmentSteps(runs.run)]
}

function isWorkInput(step: Step): step is WorkInput {
  return step._tag !== 'Permission'
}

function partOf(step: WorkInput, views: readonly ThreadView[]): Part | 'work' | null {
  if (step._tag !== 'Tool' || step.status === 'failed') return 'work'
  if (step.name === SHOW_TOOL) {
    if (step.view === null) return null
    const found = views.find((view) => view.first === step.id)
    if (found === undefined || found.view.where === 'preview') return null
    return { _tag: 'View', id: step.id, key: found.key, view: found.view }
  }
  if (step.name === ASK_TOOL) {
    const text = step.status === 'done' ? answeredText(step.output) : null
    return text === null ? null : { _tag: 'Answered', id: step.id, text }
  }
  return 'work'
}

/** The line a question leaves once answered: `Chose 0.9.0`. */
export function answeredText(output: string): string | null {
  const line = output.trim()
  if (line === ASK_SKIPPED) return 'Skipped'
  if (line.startsWith(ASK_CHOSE)) return `Chose ${line.slice(ASK_CHOSE.length)}`
  if (line.startsWith(ASK_ANSWERED)) return `Answered ${line.slice(ASK_ANSWERED.length)}`
  return null
}

/** The views the Preview tab offers: those pi showed there, and titled ones the user can open there. */
export function previewViews(views: readonly ThreadView[]): readonly ThreadView[] {
  return views.filter((view) => view.view.where === 'preview' || view.view.title !== undefined)
}

/** The MCP calls of a run of work, which may come with an app of their server's. */
export function mcpCalls(segment: Segment): readonly ToolStep[] {
  if (segment._tag !== 'Work') return []
  return segment.steps.flatMap((step) =>
    step._tag === 'Tools' ? step.calls.filter((call) => call.name.startsWith('mcp__') && call.status === 'done') : [],
  )
}

/** The view the Preview tab shows for a thread, by its key; null while it shows a browser or a device. */
export const previewViewAtom = Atom.family((_threadId: ThreadId) => Atom.make<string | null>(null).pipe(Atom.keepAlive))

/** The app an MCP server gives a finished call, or null when it gives none. */
export const mcpAppAtom = Atom.family(
  ({ threadId, callId }: { readonly threadId: ThreadId; readonly callId: string }) =>
    HostClient.runtime.atom(HostClient.use((client) => client('GetMcpApp', { threadId, callId }))),
)

export const viewCommand = {
  callTool: HostClient.mutation('CallMcpAppTool'),
  readResource: HostClient.mutation('ReadMcpAppResource'),
  send: HostClient.mutation('Send'),
}

/** What to say when a view or app command fails. */
export function describeViewFailure(cause: Cause.Cause<ViewsError | AppError | RpcClientError>): string {
  return Option.match(Cause.findErrorOption(cause), {
    onNone: () => 'Something went wrong in pier.',
    onSome: (error) => (error._tag === 'RpcClientError' ? "Can't reach the host." : error.message),
  })
}
