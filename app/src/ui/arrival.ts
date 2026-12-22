import { useAtomValue } from '@effect/atom-react'
import type { Atom } from 'effect/reactivity'
import { AsyncResult } from 'effect/reactivity'
import { type RefObject, useEffect, useLayoutEffect, useRef } from 'react'
import { windowReady } from '../state/connection.ts'

/** Keyframes that bring an element in, from the DS and the area sheets. */
const ENTRANCES: ReadonlySet<string> = new Set([
  'pd-up',
  'pd-fade',
  'pd-grow',
  'pd-swap',
  'pd-pop',
  'pd-draw',
  'pier-thinking-in',
  'pier-view-grow',
])

/** Lets the crossfade in progress go on once the page or tab it opens has rendered. */
let arrived: (() => void) | null = null

/**
 * Shows what `update` renders by dissolving the old content into the new one, rather than cutting to it or having it
 * rise from an empty panel. Call it only for an update that opens another page or tab: the old frame holds until one
 * arrives, for at most 300ms. Without view transitions, or with reduced motion, it just updates.
 */
export function crossfade(update: () => void): void {
  if (typeof document.startViewTransition !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    update()
    return
  }
  arrived?.()
  const transition = document.startViewTransition(
    () =>
      new Promise<void>((resolve) => {
        const timeout = setTimeout(done, 300)
        function done() {
          clearTimeout(timeout)
          if (arrived === done) arrived = null
          resolve()
        }
        arrived = done
        update()
      }),
  )
  // A click during the dissolve starts the next one, which skips this one: its `ready` rejects, as expected.
  transition.ready.catch(() => undefined)
}

/**
 * Opens the page or tab named by `key` at rest: what its first render shows was already known, so the entrance
 * animations that render started end at once, before the first paint. What appears after that still animates in.
 */
export function useArrival(ref: RefObject<HTMLElement | null>, key: string): void {
  const shown = useRef<string | null>(null)
  useLayoutEffect(() => {
    function justStarted(animation: Animation): boolean {
      const time = animation.currentTime
      return time === null || (typeof time === 'number' && time < 50)
    }

    if (shown.current === key) return
    shown.current = key
    for (const animation of ref.current?.getAnimations({ subtree: true }) ?? []) {
      if (animation instanceof CSSAnimation && ENTRANCES.has(animation.animationName) && justStarted(animation)) {
        animation.finish()
      }
    }
    arrived?.()
  })
}

/**
 * Has the desktop shell show the window once `content`, what its first page shows, has arrived: the shell keeps a new
 * window hidden until then, so it never opens empty or on a "Loading…" frame.
 */
export function useWindowReady(content: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>): void {
  const arrived = useAtomValue(content, hasArrived)
  useEffect(() => {
    if (!arrived) return
    // After the frame that paints the content: the shell shows the window with the last frame it painted.
    const frame = requestAnimationFrame(() => setTimeout(windowReady))
    return () => cancelAnimationFrame(frame)
  }, [arrived])
}

function hasArrived(result: AsyncResult.AsyncResult<unknown, unknown>): boolean {
  return !AsyncResult.isInitial(result)
}
