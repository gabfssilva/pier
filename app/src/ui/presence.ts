import { type AnimationEvent, useEffect, useRef, useState } from 'react'

/**
 * Keeps an element on screen while it animates out. Render it while `shown`, give it its exit class while `leaving`,
 * and pass `onAnimationEnd` so it unmounts once its own exit animation ends.
 */
export function usePresence(open: boolean): {
  readonly shown: boolean
  readonly leaving: boolean
  readonly onAnimationEnd: (event: AnimationEvent<Element>) => void
} {
  const [shown, setShown] = useState(open)
  if (open && !shown) setShown(true)
  return {
    shown: open || shown,
    leaving: !open && shown,
    onAnimationEnd: (event) => {
      if (!open && event.target === event.currentTarget) setShown(false)
    },
  }
}

/** True once `value` differs from its first render's, so a change can animate while the first paint stays still. */
export function useChangedSinceMount<T>(value: T): boolean {
  const [first] = useState(value)
  const [changed, setChanged] = useState(false)
  const differs = !Object.is(value, first)
  if (differs && !changed) setChanged(true)
  return changed || differs
}

export type Presence<T> = {
  readonly item: T
  readonly key: string
  /** Not there when the list first rendered: it animates in. */
  readonly entering: boolean
  /** Gone from the list: it animates out, then `onLeft` drops it. */
  readonly leaving: boolean
}

/**
 * A list whose removed items stay in place while they animate out, and whose new items know they are new. Call
 * `onLeft` with an item's key when its exit animation ends.
 */
export function usePresentList<T>(
  items: readonly T[],
  key: (item: T) => string,
): { readonly entries: readonly Presence<T>[]; readonly onLeft: (key: string) => void } {
  const previous = useRef(items)
  const [initial] = useState(() => new Set(items.map(key)))
  const [leaving, setLeaving] = useState<ReadonlyMap<string, Leaving<T>>>(new Map())
  const next = nextLeaving(leaving, departed(previous.current, items, key), items, key)
  if (next !== leaving) setLeaving(next)
  useEffect(() => {
    previous.current = items
  })
  return {
    entries: withLeaving(items, next, key).map((entry) => ({
      ...entry,
      entering: !entry.leaving && !initial.has(entry.key),
    })),
    onLeft: (gone) => setLeaving((current) => new Map([...current].filter(([candidate]) => candidate !== gone))),
  }
}

/** An item that left, with the key of the item it followed so it can stay where it was. */
export type Leaving<T> = { readonly item: T; readonly after: string | null }

/** The items of `previous` that `items` no longer has. */
export function departed<T>(
  previous: readonly T[],
  items: readonly T[],
  key: (item: T) => string,
): ReadonlyMap<string, Leaving<T>> {
  const kept = new Set(items.map(key))
  return new Map(
    previous.flatMap((item, index) => {
      const before = previous[index - 1]
      return kept.has(key(item)) ? [] : [[key(item), { item, after: before === undefined ? null : key(before) }]]
    }),
  )
}

/**
 * What is leaving after this render: what was leaving and hasn't come back, plus what just left. The same map when
 * nothing changed, so a caller can tell whether to store it.
 */
export function nextLeaving<T>(
  leaving: ReadonlyMap<string, Leaving<T>>,
  gone: ReadonlyMap<string, Leaving<T>>,
  items: readonly T[],
  key: (item: T) => string,
): ReadonlyMap<string, Leaving<T>> {
  const present = new Set(items.map(key))
  const returned = [...leaving.keys()].some((candidate) => present.has(candidate))
  const added = [...gone.keys()].some((candidate) => !leaving.has(candidate))
  if (!returned && !added) return leaving
  return new Map([
    ...[...leaving].filter(([candidate]) => !present.has(candidate)),
    ...[...gone].filter(([candidate]) => !leaving.has(candidate)),
  ])
}

/** The items in order with each leaving item put back right after the one it followed. */
export function withLeaving<T>(
  items: readonly T[],
  leaving: ReadonlyMap<string, Leaving<T>>,
  key: (item: T) => string,
): readonly Omit<Presence<T>, 'entering'>[] {
  const present = items.map((item) => ({ item, key: key(item), leaving: false }))
  return [...leaving].reduce<readonly Omit<Presence<T>, 'entering'>[]>((entries, [gone, { item, after }]) => {
    const at = after === null ? 0 : entries.findIndex((entry) => entry.key === after) + 1
    const index = after !== null && at === 0 ? entries.length : at
    return [...entries.slice(0, index), { item, key: gone, leaving: true }, ...entries.slice(index)]
  }, present)
}
