import { Schema } from 'effect'
import { ThreadMeta, ThreadView, Turn } from './model.ts'

/** A change to a watched thread. The first patch of a watch is always a `Reset`. */
export const ThreadPatch = Schema.TaggedUnion({
  Reset: { view: ThreadView },
  Meta: { meta: ThreadMeta },
  /** Replaces the turn at `index`, or appends it when `index` is the turn count. */
  Turn: { index: Schema.Number, turn: Turn },
})
export type ThreadPatch = typeof ThreadPatch.Type

/**
 * The patches that turn `previous` into `next`. Turns, the queue and the asks are compared by reference, so the
 * producer must replace them whenever they change and keep them as they are otherwise.
 */
export function diffViews(previous: ThreadView | null, next: ThreadView): readonly ThreadPatch[] {
  if (previous === null || previous.meta.id !== next.meta.id || next.turns.length < previous.turns.length) {
    return [{ _tag: 'Reset', view: next }]
  }
  const meta = sameMeta(previous.meta, next.meta) ? [] : [{ _tag: 'Meta', meta: next.meta } as const]
  const turns = next.turns.flatMap((turn, index) =>
    previous.turns[index] === turn ? [] : [{ _tag: 'Turn', index, turn } as const],
  )
  return [...meta, ...turns]
}

export function applyPatch(view: ThreadView | null, patch: ThreadPatch): ThreadView | null {
  switch (patch._tag) {
    case 'Reset':
      return patch.view
    case 'Meta':
      return view === null ? null : { ...view, meta: patch.meta }
    case 'Turn':
      return view === null ? null : { ...view, turns: view.turns.toSpliced(patch.index, 1, patch.turn) }
  }
}

// Nested values (model, usage, queue, asks, …) are compared by reference: the host replaces them when they change.
function sameMeta(a: ThreadMeta, b: ThreadMeta): boolean {
  return META_KEYS.every((key) => Object.is(a[key], b[key]))
}

const META_KEYS = [
  'id',
  'title',
  'cwd',
  'project',
  'projectName',
  'color',
  'branch',
  'worktree',
  'parent',
  'status',
  'model',
  'permission',
  'codemode',
  'usage',
  'queue',
  'asks',
  'pinned',
  'snoozedUntil',
  'settled',
  'trust',
  'widgets',
  'inTerminal',
  'loading',
] as const satisfies readonly (keyof ThreadMeta)[]
