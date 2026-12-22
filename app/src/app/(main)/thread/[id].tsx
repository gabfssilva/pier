import { useAtom, useAtomValue } from '@effect/atom-react'
import { type AskAnswer, ThreadId, type ThreadView } from '@pier/protocol'
import { Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useLocalSearchParams } from 'expo-router'
import { type ReactNode, useEffect, useRef } from 'react'
import { command, inspectorOpenAtom, modelSettingsAtom, threadAtom } from '../../../state/atoms.ts'
import { useCommand } from '../../../state/commands.ts'
import { failureOf } from '../../../state/failures.ts'
import { useChangedSinceMount, usePresence } from '../../../ui/presence.ts'
import { BuiltinBridge } from '../../../ui/preview/BuiltinBridge.tsx'
import { NoticePanel } from '../../../ui/Shell.tsx'
import { Composer } from '../../../ui/thread/Composer.tsx'
import { Inspector } from '../../../ui/thread/Inspector.tsx'
import { ThreadHeader } from '../../../ui/thread/ThreadHeader.tsx'
import { Transcript } from '../../../ui/thread/Transcript.tsx'

export default function ThreadScreen() {
  const { id } = useLocalSearchParams<{ id: string }>()
  return (
    <>
      <BuiltinBridge />
      {Option.match(Schema.decodeUnknownOption(ThreadId)(id), {
        onNone: () => <NoticePanel>This thread doesn't exist.</NoticePanel>,
        onSome: (threadId) => <Thread key={threadId} threadId={threadId} />,
      })}
    </>
  )
}

function Thread({ threadId }: { readonly threadId: ThreadId }) {
  const result = useAtomValue(threadAtom(threadId))
  return AsyncResult.match(result, {
    onInitial: () => <NoticePanel>Connecting…</NoticePanel>,
    onFailure: () => <NoticePanel>Can't reach the host.</NoticePanel>,
    onSuccess: ({ value }) => {
      switch (value._tag) {
        case 'Loading':
          return <NoticePanel>Loading…</NoticePanel>
        case 'Missing':
          return <NoticePanel>The host doesn't know this thread.</NoticePanel>
        case 'Ready':
          return <ThreadBody view={value.view} />
      }
    },
  })
}

function ThreadBody({ view }: { readonly view: ThreadView }) {
  const [inspectorOpen, setInspectorOpen] = useAtom(inspectorOpenAtom)
  const inspector = usePresence(inspectorOpen)
  // The inspector grows in when it is opened here, not when a thread opens with it already open.
  const toggled = useChangedSinceMount(inspectorOpen)
  const answerAsk = useCommand(command.answerAsk)
  const restore = useCommand(command.restoreCheckpoint)
  const settle = useCommand(command.settle)
  const settings = Option.getOrNull(AsyncResult.value(useAtomValue(modelSettingsAtom)))
  const { meta } = view
  const threadId = meta.id
  const last = view.turns.at(-1)
  const failure = last === undefined ? null : failureOf(last, view.turns.length, settings)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.metaKey || event.altKey) return
      const key = event.key.toLowerCase()
      if (key === 'j' && !event.shiftKey) {
        event.preventDefault()
        setInspectorOpen(!inspectorOpen)
      } else if (key === 's' && event.shiftKey) {
        event.preventDefault()
        void settle({ payload: { threadId, settled: !meta.settled } })
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  return (
    <>
      <main className="pd-panel">
        <ThreadHeader meta={meta} />
        <StickToBottom turns={view.turns.length}>
          <Transcript
            turns={view.turns}
            meta={meta}
            failure={failure}
            onAnswer={(askId: string, answer: AskAnswer) => void answerAsk({ payload: { threadId, askId, answer } })}
            onRestore={(checkpointId) => void restore({ payload: { threadId, checkpointId } })}
          />
        </StickToBottom>
        <Composer meta={meta} failure={failure} />
      </main>
      {inspector.shown ? (
        <Inspector
          threadId={threadId}
          motion={inspector.leaving ? 'leave' : toggled ? 'enter' : 'still'}
          onAnimationEnd={inspector.onAnimationEnd}
        />
      ) : null}
    </>
  )
}

/**
 * Scrolls with the transcript while it is read at its end, and leaves it alone once the user scrolls up. A new turn
 * brings it back to the end.
 */
function StickToBottom({ turns, children }: { readonly turns: number; readonly children: ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  useEffect(() => {
    const element = scroller.current
    const content = element?.firstElementChild
    if (element == null || content == null) return
    const stick = () => {
      if (pinned.current) element.scrollTop = element.scrollHeight
    }
    stick()
    const observer = new ResizeObserver(stick)
    observer.observe(content)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    pinned.current = true
    const element = scroller.current
    if (element !== null) element.scrollTop = element.scrollHeight
  }, [turns])

  return (
    <div
      ref={scroller}
      className="pier-scroll"
      onScroll={(event) => {
        const element = event.currentTarget
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48
      }}
    >
      {children}
    </div>
  )
}
