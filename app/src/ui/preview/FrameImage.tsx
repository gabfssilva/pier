import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { Frame, FramePoint, ThreadId, UserInput } from '@pier/protocol'
import { Exit, Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type KeyboardEvent, type PointerEvent, useCallback, useEffect, useRef, useState, type WheelEvent } from 'react'
import { describePreviewFailure, framesAtom, previewCommand, usePreviewCommand } from '../../state/preview.ts'

/**
 * The latest frame of a browser or device. With `onInput`, the user's clicks, drags, wheel and typing go to the target;
 * `onFrame` reports each frame's size, `resize` the viewer's size in CSS pixels.
 */
export function FrameImage({
  threadId,
  target,
  onInput,
  fit,
  resize = false,
  onFrame,
  label,
}: {
  readonly threadId: ThreadId
  readonly target: string
  /** Null while the frame is only watched. */
  readonly onInput: ((input: UserInput) => void) | null
  readonly fit: 'contain' | 'cover'
  readonly resize?: boolean
  readonly onFrame?: (frame: Frame) => void
  readonly label: string
}) {
  const frame = Option.getOrNull(AsyncResult.value(useAtomValue(framesAtom({ threadId, target }))))
  const resizeView = usePreviewCommand(previewCommand.resize)
  const interactive = onInput !== null
  const box = useRef<HTMLDivElement>(null)
  const pressed = useRef<FramePoint | null>(null)

  useEffect(() => {
    if (frame !== null) onFrame?.(frame)
  }, [frame, onFrame])

  // The page lays out at the viewer's size, so what pi sees is what the user sees.
  useEffect(() => {
    const element = box.current
    if (!resize || element === null) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(([entry]) => {
      if (entry === undefined) return
      clearTimeout(timer)
      const { width, height } = entry.contentRect
      timer = setTimeout(
        () =>
          resizeView.run({
            payload: {
              threadId,
              target,
              width: Math.round(width),
              height: Math.round(height),
              scale: window.devicePixelRatio,
            },
          }),
        150,
      )
    })
    observer.observe(element)
    return () => {
      clearTimeout(timer)
      observer.disconnect()
    }
  }, [resize, threadId, target, resizeView.run])

  /** Where a pointer is on the drawn picture, in fractions of it. */
  const pointOf = (event: { readonly clientX: number; readonly clientY: number }): FramePoint | null => {
    const element = box.current
    if (element === null || frame === null) return null
    const rect = element.getBoundingClientRect()
    const ratio =
      fit === 'contain'
        ? Math.min(rect.width / frame.width, rect.height / frame.height)
        : Math.max(rect.width / frame.width, rect.height / frame.height)
    const width = frame.width * ratio
    const height = frame.height * ratio
    const x = (event.clientX - rect.left - (rect.width - width) / 2) / width
    const y = (event.clientY - rect.top - (rect.height - height) / 2) / height
    return x < 0 || x > 1 || y < 0 || y > 1 ? null : { x, y }
  }

  const handlers =
    onInput === null
      ? {}
      : {
          role: 'application',
          'aria-label': label,
          tabIndex: 0,
          onPointerDown: (event: PointerEvent<HTMLDivElement>) => {
            event.currentTarget.focus()
            pressed.current = pointOf(event)
          },
          onPointerUp: (event: PointerEvent<HTMLDivElement>) => {
            const from = pressed.current
            const to = pointOf(event)
            pressed.current = null
            if (from === null || to === null) return
            const moved = Math.hypot(to.x - from.x, to.y - from.y)
            onInput(moved < 0.01 ? { _tag: 'Tap', at: from } : { _tag: 'Drag', from, to })
          },
          onWheel: (event: WheelEvent<HTMLDivElement>) => {
            const at = pointOf(event)
            const rect = event.currentTarget.getBoundingClientRect()
            if (at !== null)
              onInput({ _tag: 'Scroll', at, dx: event.deltaX / rect.width, dy: event.deltaY / rect.height })
          },
          onKeyDown: (event: KeyboardEvent<HTMLDivElement>) => {
            event.preventDefault()
            const modifiers = [
              event.metaKey ? 'Meta' : null,
              event.ctrlKey ? 'Control' : null,
              event.altKey ? 'Alt' : null,
            ].filter((part) => part !== null)
            if (event.key.length === 1 && modifiers.length === 0) onInput({ _tag: 'Text', text: event.key })
            else if (!['Meta', 'Control', 'Alt', 'Shift'].includes(event.key)) {
              onInput({ _tag: 'Key', key: [...modifiers, event.key].join('+') })
            }
          },
        }

  return (
    <div ref={box} className="pv-frame" data-fit={fit} data-interactive={interactive ? '' : undefined} {...handlers}>
      {frame === null ? null : (
        <img alt={interactive ? '' : label} draggable={false} src={`data:${frame.mimeType};base64,${frame.data}`} />
      )}
    </div>
  )
}

/** The user's input on a frame, and the last one that failed with why. */
export type FrameInput = {
  readonly send: (input: UserInput) => void
  readonly failure: { readonly input: UserInput; readonly message: string } | null
  readonly dismiss: () => void
}

/** Sends the user's input on a frame to its target; the view chooses where a failure shows. */
export function useFrameInput(threadId: ThreadId, target: string): FrameInput {
  const sendInput = useAtomSet(previewCommand.input, { mode: 'promiseExit' })
  const [failure, setFailure] = useState<FrameInput['failure']>(null)
  const send = useCallback(
    (input: UserInput) => {
      setFailure(null)
      void sendInput({ threadId, target, input }).then((exit) => {
        if (Exit.isFailure(exit)) setFailure({ input, message: describePreviewFailure(exit.cause) })
      })
    },
    [sendInput, threadId, target],
  )
  const dismiss = useCallback(() => setFailure(null), [])
  return { send, failure, dismiss }
}
