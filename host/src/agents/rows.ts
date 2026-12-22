import type { ChildStatus, ChildThread, ModelRef, Step, ThreadId, Turn } from '@pier/protocol'
import type { LiveThread } from '../thread/live.ts'
import { titleOf } from '../thread/live.ts'

/** A child's row in its parent, but for its patch, which git decides. */
export function childRow(
  id: ThreadId,
  thread: LiveThread,
  modelName: (ref: ModelRef) => string,
): Omit<ChildThread, 'patch'> {
  const status = childStatus(thread)
  const first = thread.turns.find((turn) => turn.prompt !== '')
  const last = thread.turns.at(-1)
  const model = thread.lastResponse?.ref ?? thread.selection
  const settled = status !== 'queued' && status !== 'working'
  return {
    threadId: id,
    call: thread.agent === null || thread.agent.call === null ? null : topCall(thread.agent.call),
    name: thread.agent?.name ?? titleOf(thread.name, thread.turns),
    status,
    line: lineOf(thread, status),
    model: model === null ? null : modelName(model),
    startedAt: thread.queued || first === undefined ? null : first.startedAt,
    endedAt: settled && last !== undefined && last.durationMs !== null ? last.startedAt + last.durationMs : null,
    answer: status === 'done' || status === 'needs-you' ? (last?.answer ?? '') : '',
  }
}

/** The call a row sits under: a call a codemode script made has the id `<script call>/<n>`. */
export function topCall(call: string): string {
  return call.split('/')[0] ?? call
}

export function childStatus(thread: LiveThread): ChildStatus {
  if (thread.queued) return 'queued'
  if (thread.asks.length > 0) return 'needs-you'
  if (thread.running) return 'working'
  switch (thread.turns.at(-1)?.status) {
    case undefined:
    case 'working':
      return 'working'
    case 'done':
      return 'done'
    case 'aborted':
      return 'stopped'
    case 'failed':
    case 'exited':
      return 'failed'
  }
}

/** What the child does now, or how it ended, in a line. */
export function lineOf(thread: LiveThread, status: ChildStatus): string {
  const last = thread.turns.at(-1)
  switch (status) {
    case 'queued':
      return 'Queued'
    case 'needs-you': {
      const ask = thread.asks[0]
      return ask === undefined ? 'Waiting for you' : ask.title
    }
    case 'working':
      return last === undefined ? 'Starting' : activityOf(last)
    case 'done':
      return firstLine(last?.answer ?? '') || 'Returned without an answer'
    case 'failed':
      return firstLine(last?.error ?? '') || 'Failed'
    case 'stopped':
      return 'Stopped'
  }
}

function activityOf(turn: Turn): string {
  const running = turn.steps.findLast((step) => step._tag === 'Tool' && step.status === 'running')
  if (running?._tag === 'Tool') return toolLine(running)
  if (turn.answer !== '') return firstLine(turn.answer)
  const latest = turn.steps.at(-1)
  if (latest?._tag === 'Thought') return latest.streaming ? 'Thinking' : firstLine(latest.text) || 'Thinking'
  if (latest?._tag === 'Retry') return `Retrying ${latest.provider}`
  return 'Working'
}

function toolLine(step: Extract<Step, { readonly _tag: 'Tool' }>): string {
  const subject = step.summary === '' ? '' : ` ${firstLine(step.summary)}`
  switch (step.name) {
    case 'read':
      return `Reading${subject}`
    case 'bash':
      return `Running${subject}`
    case 'edit':
    case 'write':
      return `Editing${subject}`
    case 'grep':
    case 'find':
    case 'ls':
      return `Searching${subject}`
    case 'codemode':
      return 'Running a script'
    default:
      return `${step.name}${subject}`
  }
}

/** The first line with text, without the Markdown marks that would show as text in a row. */
function firstLine(text: string): string {
  const line = text.split('\n').find((candidate) => candidate.trim() !== '') ?? ''
  return line
    .trim()
    .replace(/^(#+|[-*>]|\d+\.)\s+/, '')
    .replace(/\*\*|`/g, '')
}
