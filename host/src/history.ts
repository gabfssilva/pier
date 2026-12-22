import type { History, HistoryNode, ThreadId, ThreadStatus, Turn, Usage } from '@pier/protocol'

/** A session forked or cloned from the thread: pi keeps the entry ids of what it copied. */
export type Fork = {
  readonly threadId: ThreadId
  readonly title: string
  /** Unix milliseconds the fork was made. */
  readonly createdAt: number
  /** The entry ids of the fork's prompts. */
  readonly promptIds: readonly string[]
}

/** A child thread the thread started. */
export type Child = {
  readonly threadId: ThreadId
  readonly title: string
  readonly status: ThreadStatus
  /** The tool call that started it, as the turn's steps name it. */
  readonly call: string | null
  /** Unix milliseconds the child started. */
  readonly createdAt: number
}

/** Usage and the models that answered, with those of the thread's child threads added in. */
export type Totals = {
  readonly usage: Usage
  readonly paidModels: readonly string[]
  readonly localModels: readonly string[]
  /** How many child threads the totals include. */
  readonly childThreads: number
}

/** What a thread adds to the totals: its usage and the models that answered in it, as `provider/id`. */
export type Spend = {
  readonly usage: { readonly input: number; readonly output: number; readonly cost: number }
  readonly paid: ReadonlySet<string>
  readonly models: ReadonlySet<string>
}

/**
 * The thread's usage with its child threads' added; models are named by `model`, and a free model counts as local when
 * it runs on this machine.
 */
export function totalsOf(
  thread: Spend,
  contextPercent: number | null,
  children: readonly Spend[],
  model: (key: string) => { readonly name: string; readonly local: boolean },
): Totals {
  const all = [thread, ...children]
  const paid = new Set(all.flatMap((spend) => [...spend.paid]))
  const free = [...new Set(all.flatMap((spend) => [...spend.models]))].filter((key) => !paid.has(key))
  return {
    usage: {
      input: all.reduce((sum, spend) => sum + spend.usage.input, 0),
      output: all.reduce((sum, spend) => sum + spend.usage.output, 0),
      cost: all.reduce((sum, spend) => sum + spend.usage.cost, 0),
      contextPercent,
    },
    paidModels: [...new Set([...paid].map((key) => model(key).name))],
    localModels: [...new Set(free.filter((key) => model(key).local).map((key) => model(key).name))],
    childThreads: children.length,
  }
}

/**
 * The History rail: each prompt with the checkpoints and compactions of its turn, each child thread after the steps of
 * the turn that started it, and each fork after the last prompt it shares with this thread.
 */
export function buildHistory(
  turns: readonly Turn[],
  forks: readonly Fork[],
  children: readonly Child[],
  totals: Totals,
): History {
  const forkPoint = (fork: Fork) => {
    const shared = new Set(fork.promptIds)
    return turns.findLastIndex((turn) => turn.entryId !== null && shared.has(turn.entryId))
  }
  const forkNodes = (index: number): readonly HistoryNode[] =>
    forks
      .filter((fork) => forkPoint(fork) === index)
      .toSorted((a, b) => a.createdAt - b.createdAt)
      .map((fork) => ({
        _tag: 'Fork',
        id: `fork-${fork.threadId}`,
        threadId: fork.threadId,
        title: fork.title,
        at: fork.createdAt,
      }))
  const compactions = turns.flatMap((turn, index) =>
    turn.steps.some((step) => step._tag === 'Compacted') ? [index] : [],
  )

  const nodes = turns.flatMap((turn, index): readonly HistoryNode[] => {
    const prompt: readonly HistoryNode[] =
      turn.prompt === '' && turn.attachments.length === 0
        ? []
        : [{ _tag: 'Prompt', id: turn.entryId ?? turn.id, text: turn.prompt, at: turn.startedAt }]
    const steps = turn.steps.flatMap((step): readonly HistoryNode[] => {
      switch (step._tag) {
        case 'Checkpoint':
          return [{ _tag: 'Checkpoint', id: step.id, files: step.files }]
        case 'Compacted': {
          const previous = compactions.filter((other) => other < index).at(-1) ?? -1
          return [{ _tag: 'Compacted', id: step.id, turns: index - previous }]
        }
        default:
          return []
      }
    })
    const started = children
      .filter((child) => turnOf(child) === index)
      .map(
        (child): HistoryNode => ({
          _tag: 'Child',
          id: `child-${child.threadId}`,
          threadId: child.threadId,
          title: child.title,
          status: child.status,
        }),
      )
    return [...prompt, ...steps, ...started, ...forkNodes(index)]
  })

  /** The turn whose steps hold the call that started the child, else the latest that started before it. */
  function turnOf(child: Child): number {
    const byCall = turns.findIndex((turn) => turn.steps.some((step) => step.id === child.call))
    if (byCall !== -1) return byCall
    const before = turns.findLastIndex((turn) => turn.startedAt <= child.createdAt)
    return before === -1 ? turns.length - 1 : before
  }

  return { ...totals, nodes: [...forkNodes(-1), ...nodes] }
}
