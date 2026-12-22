import { useAtomSet } from '@effect/atom-react'
import { ThreadId } from '@pier/protocol'
import { Effect, Option, Schema, Stream } from 'effect'
import { Atom } from 'effect/reactivity'
import { router } from 'expo-router'
import type { MouseEvent, ReactNode } from 'react'
import { childrenAtom } from '../state/agents.ts'
import { changesAtom, threadAtom } from '../state/atoms.ts'
import { crossfade } from './arrival.ts'

const THREAD = '/thread/'

export function threadHref(threadId: string): string {
  return `${THREAD}${encodeURIComponent(threadId)}`
}

export function newThreadHref(cwd: string | null): string {
  return cwd === null ? '/' : `/?cwd=${encodeURIComponent(cwd)}`
}

/** Where `open` goes, and whether it takes the place of the current page in the history. */
export type Destination = { readonly href: string; readonly replace?: boolean }

/** The thread a path opens, if it opens one. */
function threadOf(href: string): ThreadId | null {
  if (!href.startsWith(THREAD)) return null
  return Option.getOrNull(Schema.decodeUnknownOption(ThreadId)(decodeURIComponent(href.slice(THREAD.length))))
}

/** What the page at `href` shows on its first frame and has to ask the host for. */
function dataOf(href: string): readonly Atom.Atom<unknown>[] {
  const thread = threadOf(href)
  return thread === null ? [] : [threadAtom(thread), changesAtom(thread), childrenAtom(thread)]
}

/**
 * Starts loading a link's page once the pointer rests on it, so a click opens it with its content. Resting, not
 * passing: running the pointer down the sidebar shouldn't open a stream per thread on the host.
 */
const prefetchAtom = Atom.fn(
  Effect.fnUntraced(function* (href: string, get: Atom.FnContext) {
    yield* Effect.sleep('80 millis')
    for (const atom of dataOf(href)) get.registry.get(atom)
  }),
).pipe(Atom.keepAlive)

/**
 * Opens a page in place of the current one. A thread opens once the host has sent it, or after 400ms, so the old page
 * stays until the new one can show its content instead of a loading line; the old page then dissolves into it. A newer
 * call interrupts one still waiting.
 */
const openAtom = Atom.fn(
  Effect.fnUntraced(function* ({ href, replace = false }: Destination, get: Atom.FnContext) {
    const thread = threadOf(href)
    if (thread !== null) {
      for (const atom of dataOf(href)) get.registry.get(atom)
      yield* get.streamResult(threadAtom(thread)).pipe(
        Stream.filter((state) => state._tag !== 'Loading'),
        Stream.runHead,
        Effect.timeoutOption('400 millis'),
        Effect.ignore,
      )
    }
    if (`${location.pathname}${location.search}` === href) return
    crossfade(() => (replace ? router.replace(href) : router.push(href)))
  }),
).pipe(Atom.keepAlive)

/** Opens a page in place of the current one; see `openAtom`. */
export function useOpen(): (destination: Destination) => void {
  return useAtomSet(openAtom)
}

/**
 * An in-app link: a real `<a>` that opens its page through `useOpen`, so a plain click doesn't reload the window, and
 * that starts loading a thread's page while the pointer rests on it.
 */
export function AppLink({
  href,
  className,
  current,
  label,
  children,
}: {
  readonly href: string
  readonly className: string
  readonly current?: boolean
  readonly label?: string
  readonly children: ReactNode
}) {
  const open = useOpen()
  const prefetch = useAtomSet(prefetchAtom)
  function onClick(event: MouseEvent<HTMLAnchorElement>) {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return
    event.preventDefault()
    open({ href })
  }
  return (
    <a
      className={className}
      href={href}
      aria-current={current === true ? 'page' : undefined}
      aria-label={label}
      onClick={onClick}
      onPointerEnter={() => prefetch(href)}
      onPointerLeave={() => prefetch(Atom.Interrupt)}
      onFocus={() => prefetch(href)}
    >
      {children}
    </a>
  )
}
