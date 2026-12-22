import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { InboxItem } from '@pier/protocol'
import { Option, Predicate, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { usePathname } from 'expo-router'
import { useEffect, useRef, useState } from 'react'
import { command, inspectorOpenAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import {
  freshItems,
  inboxAtom,
  inboxCommand,
  knownAfter,
  type Notice,
  NoticeReply,
  noticeOf,
  threadOfPath,
  useReportedCommand,
} from '../../state/inbox.ts'
import { threadHref, useOpen } from '../links.tsx'

/**
 * Tells the user about new Inbox items with native notifications, and does what their buttons say. The thread in view
 * counts as seen while the window has focus: its items are read and it is not notified about.
 */
export function InboxNotifier() {
  const items = Option.getOrNull(AsyncResult.value(useAtomValue(inboxAtom)))
  const viewing = threadOfPath(usePathname())
  const focused = useFocused()
  const seen = useReportedCommand(inboxCommand.seenThread)
  const act = useReportedCommand(inboxCommand.act)
  const markRead = useReportedCommand(inboxCommand.markRead)
  const answerAsk = useCommand(command.answerAsk)
  const setInspectorOpen = useAtomSet(inspectorOpenAtom)
  const open = useOpen()
  const known = useRef<ReadonlySet<string> | null>(null)
  const latest = useRef<ReadonlyMap<string, InboxItem>>(new Map())

  useEffect(() => {
    if (items === null) return
    latest.current = new Map([...latest.current, ...items.map((item) => [item.id, item] as const)])
    const before = known.current
    known.current = knownAfter(before, items)
    if (before === null) return
    for (const item of freshItems(items, before, focused ? viewing : null)) notify(noticeOf(item))
  }, [items])

  useEffect(() => {
    if (viewing === null || !focused || items === null) return
    const owed = items.some((item) => item.thread?.id === viewing && (!item.read || (item.woke && item.ask === null)))
    if (owed) void seen({ payload: { threadId: viewing } })
  }, [viewing, focused, items])

  useEffect(
    () =>
      onNotification(({ id, action }) => {
        const item = latest.current.get(id)
        if (item === undefined) return
        switch (action) {
          case 'open':
            open({ href: item.thread === null ? `/inbox?item=${encodeURIComponent(id)}` : threadHref(item.thread.id) })
            return
          case 'allow-once':
            if (item.ask === null || item.thread === null) return
            void answerAsk({
              payload: {
                threadId: item.thread.id,
                askId: item.ask.id,
                answer: { _tag: 'Permission', decision: 'once' },
              },
            })
            return
          case 'review-changes':
            if (item.thread === null) return
            void markRead({ payload: { ids: [id] } })
            setInspectorOpen(true)
            open({ href: threadHref(item.thread.id) })
            return
          case 'retry':
          case 'run-now':
            void act({ payload: { id, action } })
            return
        }
      }),
    [],
  )

  return null
}

/** Whether the window has focus, so the thread on screen is really in front of the user. */
function useFocused(): boolean {
  const [focused, setFocused] = useState(() => document.hasFocus())
  useEffect(() => {
    const onFocus = () => setFocused(true)
    const onBlur = () => setFocused(false)
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
    }
  }, [])
  return focused
}

/** The desktop shell's bridge; a browser has none, and gets no notifications. */
function shell(): object | null {
  const value: unknown = Reflect.get(globalThis, 'pier')
  return Predicate.isObject(value) ? value : null
}

function notify(notice: Notice): void {
  const bridge = shell()
  const send: unknown = bridge === null ? undefined : Reflect.get(bridge, 'notify')
  if (Predicate.isFunction(send)) Reflect.apply(send, bridge, [notice])
}

/** Listens for clicks on notifications and their buttons; returns how to stop. */
function onNotification(listener: (reply: NoticeReply) => void): () => void {
  const bridge = shell()
  const subscribe: unknown = bridge === null ? undefined : Reflect.get(bridge, 'onNotification')
  if (!Predicate.isFunction(subscribe)) return () => undefined
  const stop: unknown = Reflect.apply(subscribe, bridge, [
    (reply: unknown) => Option.map(Schema.decodeUnknownOption(NoticeReply)(reply), listener),
  ])
  return () => {
    if (Predicate.isFunction(stop)) Reflect.apply(stop, undefined, [])
  }
}
