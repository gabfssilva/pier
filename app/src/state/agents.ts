import type { ChildThread, Step, ThreadId, Turn } from '@pier/protocol'
import { Effect, Schedule, Stream } from 'effect'
import { Atom } from 'effect/reactivity'
import { keepRecent } from './atoms.ts'
import { formatDuration } from './format.ts'
import { HostClient } from './HostClient.ts'
import { plural } from './timeline.ts'

/** The child threads of a thread in the order they started, kept current by the host. */
export const childrenAtom = Atom.family((threadId: ThreadId) =>
  HostClient.runtime
    .atom(
      Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchChildren', { threadId })))).pipe(
        Stream.retry(Schedule.spaced('1 second')),
      ),
    )
    .pipe(keepRecent),
)

export const applyChildPatch = HostClient.mutation('ApplyChildPatch')

/**
 * The children each turn shows, by turn id: a child sits in the turn whose steps hold the call that started it; one
 * started another way, in the latest turn that began before it.
 */
export function childrenByTurn(
  turns: readonly Turn[],
  children: readonly ChildThread[],
): ReadonlyMap<string, readonly ChildThread[]> {
  const turnOf = (child: ChildThread) => {
    const byCall = turns.find((turn) => turn.steps.some((step) => step.id === child.call))
    if (byCall !== undefined) return byCall
    const started = child.startedAt ?? Number.POSITIVE_INFINITY
    return turns.findLast((turn) => turn.startedAt <= started) ?? turns.at(-1)
  }
  const placed = new Map<string, readonly ChildThread[]>()
  for (const child of children) {
    const turn = turnOf(child)
    if (turn !== undefined) placed.set(turn.id, [...(placed.get(turn.id) ?? []), child])
  }
  return placed
}

/** pi's name for pier's `agent.wait`. */
const WAIT_TOOL = 'pier_agent_wait'

/**
 * A turn's steps on each side of its children's card: the card follows the first call that started one of them. The
 * calls that started them are the card's rows and the waits for them its returned line, so both leave the trail; a
 * codemode script that made them stays in it.
 */
export function aroundChildren(
  steps: readonly Step[],
  children: readonly ChildThread[],
): { readonly before: readonly Step[]; readonly after: readonly Step[] } {
  const calls = new Set(children.flatMap((child) => (child.call === null ? [] : [child.call])))
  const first = steps.findIndex((step) => calls.has(step.id))
  const kept = (step: Step) =>
    !(step._tag === 'Tool' && step.script === null && (calls.has(step.id) || step.name === WAIT_TOOL))
  if (first === -1) return { before: steps, after: [] }
  return { before: steps.slice(0, first + 1).filter(kept), after: steps.slice(first + 1).filter(kept) }
}

/** A child is waiting or working until its run ends. */
export function hasEnded(child: ChildThread): boolean {
  return child.status === 'done' || child.status === 'failed' || child.status === 'stopped'
}

/** The line under the card once every child ended: how many returned, and the time from the first start to the last end. */
export function returnedLine(
  children: readonly ChildThread[],
): { readonly label: string; readonly duration: string | null } | null {
  if (children.length === 0 || !children.every(hasEnded)) return null
  const done = children.filter((child) => child.status === 'done').length
  const failed = children.filter((child) => child.status === 'failed').length
  const stopped = children.filter((child) => child.status === 'stopped').length
  const label = [
    done === children.length
      ? `${plural(done, 'child thread')} returned`
      : `${done} of ${plural(children.length, 'child thread')} returned`,
    ...(failed === 0 ? [] : [`${failed} failed`]),
    ...(stopped === 0 ? [] : [`${stopped} stopped`]),
  ].join(', ')
  const starts = children.flatMap((child) => (child.startedAt === null ? [] : [child.startedAt]))
  const ends = children.flatMap((child) => (child.endedAt === null ? [] : [child.endedAt]))
  const duration = starts.length === 0 || ends.length === 0 ? null : Math.max(...ends) - Math.min(...starts)
  return { label, duration: duration === null ? null : formatDuration(duration) }
}

/** How long a child has worked: up to `now` in whole seconds while it works, to its end once it ended. */
export function elapsed(child: ChildThread, now: number | null): string | null {
  if (child.startedAt === null) return null
  if (child.endedAt !== null) return formatDuration(child.endedAt - child.startedAt)
  if (now === null) return null
  const seconds = Math.max(0, Math.floor((now - child.startedAt) / 1000))
  return seconds === 0 ? '0s' : formatDuration(seconds * 1000)
}

/** The note beside a thread's cost: the paid models that make it up, or the local models that answered for free. */
export function costNote(paidModels: readonly string[], localModels: readonly string[]): string | null {
  if (paidModels.length > 0) {
    return localModels.length === 0 ? paidModels.join(', ') : `${paidModels.join(', ')} · local models $0`
  }
  if (localModels.length === 0) return null
  return `${localModels.join(', ')} ${localModels.length === 1 ? 'runs' : 'run'} locally`
}
