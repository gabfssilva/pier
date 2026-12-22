import type { ThreadHit, ThreadId, WorkflowId } from '@pier/protocol'
import { Effect } from 'effect'
import { Atom } from 'effect/reactivity'
import { HostClient } from './HostClient.ts'

/** The Search and commands palette is open; ⌘K and the sidebar's Search field open it. */
export const paletteOpenAtom = Atom.make(false).pipe(Atom.keepAlive)

/** What is typed in the palette. */
export const searchQueryAtom = Atom.make('').pipe(Atom.keepAlive)

/** The host's results for the query; typing waits a beat before asking, and the last results stay meanwhile. */
export const searchResultsAtom = HostClient.runtime.atom((get) => {
  const query = get(searchQueryAtom).trim()
  const ask = HostClient.use((client) => client('Search', { query }))
  return query === '' ? ask : Effect.andThen(Effect.sleep('80 millis'), ask)
})

/** A row of the palette. */
export type PaletteRow =
  | { readonly _tag: 'Thread'; readonly hit: ThreadHit }
  | { readonly _tag: 'Messages'; readonly count: number }
  | { readonly _tag: 'Command'; readonly command: PaletteCommand }

export type PaletteCommand =
  | { readonly _tag: 'NewThread'; readonly path: string; readonly name: string }
  | { readonly _tag: 'RunWorkflow'; readonly id: WorkflowId; readonly name: string }
  | { readonly _tag: 'OpenPreview'; readonly threadId: ThreadId }
  | { readonly _tag: 'Snooze'; readonly threadId: ThreadId }
  | { readonly _tag: 'Settle'; readonly threadId: ThreadId }
  | { readonly _tag: 'SnoozeUntil'; readonly threadId: ThreadId; readonly label: string; readonly at: number }

export type PaletteSection = { readonly label: string; readonly rows: readonly PaletteRow[] }

/** What the palette's commands depend on: the projects, the thread in view, and the workflows. */
export type CommandContext = {
  readonly projects: readonly { readonly path: string; readonly name: string }[]
  /** The thread in view, and its project folder. */
  readonly thread: { readonly id: ThreadId; readonly project: string; readonly settled: boolean } | null
  readonly workflows: readonly { readonly id: WorkflowId; readonly name: string }[]
}

/** The label a command reads as; search matches it. */
export function commandLabel(command: PaletteCommand): string {
  switch (command._tag) {
    case 'NewThread':
      return `New thread in ${command.name}`
    case 'RunWorkflow':
      return `Run workflow ${command.name}`
    case 'OpenPreview':
      return 'Open Preview'
    case 'Snooze':
      return 'Snooze this thread'
    case 'Settle':
      return 'Settle this thread'
    case 'SnoozeUntil':
      return command.label
  }
}

/**
 * The commands for a query: New thread in the project in view (or the first one), in every project the query names,
 * running each workflow, and the thread in view's own. A query that matches some commands keeps only those.
 */
export function commandsFor(context: CommandContext, query: string): readonly PaletteCommand[] {
  const terms = termsOf(query)
  const home =
    context.projects.find((project) => project.path === context.thread?.project) ?? context.projects[0] ?? null
  const named = terms.length === 0 ? [] : context.projects.filter((project) => matches(project.name, terms))
  const projects = [...(home === null ? [] : [home]), ...named.filter((project) => project !== home)]
  const thread = context.thread
  const all: readonly PaletteCommand[] = [
    ...projects.map((project): PaletteCommand => ({ _tag: 'NewThread', path: project.path, name: project.name })),
    ...context.workflows.map((workflow): PaletteCommand => ({ _tag: 'RunWorkflow', ...workflow })),
    ...(thread === null
      ? []
      : [
          { _tag: 'OpenPreview', threadId: thread.id } as const,
          { _tag: 'Snooze', threadId: thread.id } as const,
          ...(thread.settled ? [] : [{ _tag: 'Settle', threadId: thread.id } as const]),
        ]),
  ]
  const matching = all.filter((command) => matches(commandLabel(command), terms))
  return terms.length > 0 && matching.length > 0 ? matching : all
}

/** The choices of Snooze this thread, as the thread header's Snooze menu offers them. */
export function snoozeChoices(threadId: ThreadId, now: Date): readonly PaletteCommand[] {
  return [
    { _tag: 'SnoozeUntil', threadId, label: 'For 3 hours', at: now.getTime() + 3 * 3_600_000 },
    { _tag: 'SnoozeUntil', threadId, label: 'Tomorrow', at: nextMorning(now, 1) },
    { _tag: 'SnoozeUntil', threadId, label: 'Next week', at: nextMorning(now, (1 - now.getDay() + 7) % 7 || 7) },
  ]
}

/**
 * `title` cut into the parts that match a word of the query and the parts that don't. Each word marks one place, where
 * a word of the title starts with it if there is one, so a short query doesn't light up every letter it contains.
 */
export function highlight(title: string, query: string): readonly { readonly text: string; readonly match: boolean }[] {
  const lower = title.toLowerCase()
  const covered = new Set(
    termsOf(query).flatMap((term) => {
      const found = Array.from({ length: lower.length }, (_, start) => start).filter((start) =>
        lower.startsWith(term, start),
      )
      const start = found.find((index) => !/[\p{L}\p{N}]/u.test(lower[index - 1] ?? '')) ?? found[0]
      return start === undefined ? [] : Array.from({ length: term.length }, (_, offset) => start + offset)
    }),
  )
  const flags = Array.from({ length: title.length }, (_, index) => covered.has(index))
  const starts = flags.flatMap((flag, index) => (index === 0 || flag !== flags[index - 1] ? [index] : []))
  return starts.map((start, index) => ({
    text: title.slice(start, starts[index + 1] ?? title.length),
    match: flags[start] ?? false,
  }))
}

/** The next selectable index after a move, wrapping at the ends; -1 when nothing can be selected. */
export function moveSelection(index: number, count: number, step: 1 | -1): number {
  if (count === 0) return -1
  return (index + step + count) % count
}

function termsOf(query: string): readonly string[] {
  return query
    .toLowerCase()
    .split(/\s+/)
    .filter((term) => term !== '')
}

function matches(label: string, terms: readonly string[]): boolean {
  const lower = label.toLowerCase()
  return terms.every((term) => lower.includes(term))
}

function nextMorning(from: Date, days: number): number {
  const date = new Date(from)
  date.setDate(date.getDate() + days)
  date.setHours(9, 0, 0, 0)
  return date.getTime()
}
