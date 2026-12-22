import type { ReactNode } from 'react'
import { type Presence, usePresentList } from './presence.ts'

/**
 * Renders a list whose items grow in when they arrive and fold away when they leave. Each item sits in a wrapper that
 * carries the animation, so the item's own markup stays as the DS draws it.
 */
export function Present<T>({
  items,
  keyOf,
  enter = 'pd-grow',
  leave = 'pd-shrink',
  children,
}: {
  readonly items: readonly T[]
  readonly keyOf: (item: T) => string
  readonly enter?: string
  readonly leave?: string
  readonly children: (item: T) => ReactNode
}) {
  const { entries, onLeft } = usePresentList(items, keyOf)
  return entries.map((entry) => (
    <div
      key={entry.key}
      className={motionClass(entry, enter, leave)}
      onAnimationEnd={(event) => {
        if (entry.leaving && event.target === event.currentTarget) onLeft(entry.key)
      }}
    >
      {children(entry.item)}
    </div>
  ))
}

function motionClass<T>(entry: Presence<T>, enter: string, leave: string): string | undefined {
  if (entry.leaving) return leave
  return entry.entering ? enter : undefined
}
