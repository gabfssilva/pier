import { useAtomValue } from '@effect/atom-react'
import type { Delivery, Provider, Queue, ThreadId, ThreadMeta } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type KeyboardEvent, useEffect, useState } from 'react'
import { command, hostUpAtom, modelSettingsAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import type { TurnFailure } from '../../state/failures.ts'
import { AttachmentChips, DropOverlay, ModelControls, OptionsMenu, SendButton, useAttachments } from '../composer.tsx'
import { ContextRing, Icon } from '../glyphs.tsx'
import { Present } from '../Present.tsx'
import { Failure } from '../Shell.tsx'
import { ActionButton, FailedIcon, NoticeLine, OkLine, Spinner } from './Notices.tsx'

/**
 * The message box at the bottom of a thread. While pi works, ↵ queues a follow-up and ⌘↵ steers; the queue waits in a
 * tray behind the card, where a follow-up can be sent as a steer or removed. Stop (⌘.) takes the queue back into the box.
 * The tray also says when the host or the model's server is out of reach, and when the thread is open in a terminal.
 */
export function Composer({ meta, failure }: { readonly meta: ThreadMeta; readonly failure: TurnFailure | null }) {
  const [text, setText] = useState('')
  const files = useAttachments()
  const send = useCommand(command.send)
  const stop = useCommand(command.stop)
  const promote = useCommand(command.promoteQueued)
  const remove = useCommand(command.removeQueued)
  const setPermission = useCommand(command.setPermission)
  const setCodemode = useCommand(command.setCodemode)
  const setModel = useCommand(command.setModel)
  const threadId = meta.id
  const running = meta.status === 'working' || meta.status === 'needs-you'
  const hasMessage = text.trim().length > 0 || files.drafts.length > 0
  const locked = meta.inTerminal
  const trays = useTrays(meta, failure)
  // A queued message is keyed by its text and how many equal ones come before it, so removing one doesn't rekey the rest.
  const queued = [
    ...meta.queue.steering.map((message, index) => ({ kind: 'steering', message, index }) as const),
    ...meta.queue.followUp.map((message, index) => ({ kind: 'followUp', message, index }) as const),
  ].map((item, position, all) => ({
    ...item,
    key: `${item.kind}:${all.slice(0, position).filter((other) => other.kind === item.kind && other.message === item.message).length}:${item.message}`,
  }))

  async function submit(delivery: Delivery) {
    if (!hasMessage) return
    const attachments = files.drafts.map((draft) => draft.attachment)
    setText('')
    files.clear()
    await send({ payload: { threadId, text: text.trim(), attachments, delivery } })
  }

  // pi drops what was queued when it stops; it goes back into the box, after anything typed since.
  async function stopRun() {
    const cleared = await stop({ payload: { threadId } })
    const queued = Option.match(cleared, { onNone: (): readonly string[] => [], onSome: queuedText })
    if (queued.length > 0) setText((current) => [...queued, current].filter((part) => part.trim() !== '').join('\n\n'))
  }

  useEffect(() => {
    function onKeyDown(event: globalThis.KeyboardEvent) {
      if (event.metaKey && !event.altKey && !event.shiftKey && event.key === '.' && running) {
        event.preventDefault()
        void stopRun()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  })

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    if (!running) void submit('prompt')
    else void submit(event.metaKey ? 'steer' : 'followUp')
  }

  return (
    <div className="pier-composer-dock">
      <Failure className="pier-error" />
      <div className={queued.length === 0 && !trays.any ? 'pd-composer' : 'pd-composer pd-composer-tray'}>
        {trays.rows}
        <Present items={queued} keyOf={(item) => item.key}>
          {(item) => (
            <div className="pd-queued">
              <Icon name="follow-up" size="sm" className="pd-muted" />
              <span className="pd-nav-text">{item.message}</span>
              {item.kind === 'followUp' ? (
                <button
                  type="button"
                  className="pd-btn pd-btn-sm"
                  onClick={() => void promote({ payload: { threadId, index: item.index } })}
                >
                  Steer now
                </button>
              ) : null}
              <button
                type="button"
                className="pd-btn pd-btn-sm pd-btn-icon"
                aria-label="Remove queued message"
                onClick={() => void remove({ payload: { threadId, kind: item.kind, index: item.index } })}
              >
                <Icon name="close" size="xs" />
              </button>
            </div>
          )}
        </Present>
        <div className={locked ? 'pd-composer-card pier-composer-locked' : 'pd-composer-card'} {...files.dropTarget}>
          <AttachmentChips drafts={files.drafts} onRemove={files.remove} />
          <label htmlFor="pier-message" className="pd-sr">
            Message pi
          </label>
          <textarea
            id="pier-message"
            className="pd-composer-input"
            placeholder={running ? 'Steer or queue…' : 'Ask pi anything…'}
            value={text}
            disabled={locked}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={files.onPaste}
          />
          <div className="pd-composer-bar">
            <button type="button" className="pd-btn pd-btn-icon" aria-label="Attach files" onClick={files.openPicker}>
              <Icon name="plus" />
            </button>
            {files.fileInput}
            <OptionsMenu
              permission={meta.permission}
              codemode={meta.codemode.effective}
              onPermission={(mode) => void setPermission({ payload: { threadId, mode } })}
              onCodemode={(setting) => void setCodemode({ payload: { threadId, setting } })}
            />
            <span className="pd-spacer" />
            <ModelControls
              model={meta.model}
              onChange={(model, level) => void setModel({ payload: { threadId, model, level } })}
            />
            <ContextRing percent={meta.usage.contextPercent} />
            {running && !hasMessage ? (
              <SendButton state="stop" onStop={() => void stopRun()} />
            ) : (
              <SendButton
                state={hasMessage && !locked ? 'ready' : 'idle'}
                onSend={() => void submit(running ? 'followUp' : 'prompt')}
              />
            )}
          </div>
          <DropOverlay dragging={files.dragging} />
        </div>
      </div>
    </div>
  )
}

function queuedText(queue: Queue): readonly string[] {
  return [...queue.steering, ...queue.followUp]
}

/** The rows the tray shows above the box: the host out of reach, the thread open in a terminal, a server down. */
function useTrays(meta: ThreadMeta, failure: TurnFailure | null) {
  const host = useHostTray()
  const terminal = useTerminalTray(meta.id, meta.inTerminal)
  const provider = useProviderTray(meta.id, meta.status, failure)
  const rows = [host, terminal, provider]
  return { any: rows.some((row) => row !== null), rows: <>{rows}</> }
}

function useHostTray() {
  const up = Option.getOrElse(AsyncResult.value(useAtomValue(hostUpAtom)), () => true)
  const [wasDown, setWasDown] = useState(false)
  useEffect(() => {
    if (!up) setWasDown(true)
  }, [up])
  if (!up) {
    return (
      <NoticeLine key="host" tray icon={<Spinner />}>
        Can't reach the host. Reconnecting…
      </NoticeLine>
    )
  }
  return wasDown ? (
    <OkLine key="host" tray onGone={() => setWasDown(false)}>
      Connected to the host again
    </OkLine>
  ) : null
}

function useTerminalTray(threadId: ThreadId, inTerminal: boolean) {
  const takeOver = useCommand(command.takeOver)
  const [phase, setPhase] = useState<'idle' | 'busy' | 'ok'>('idle')
  if (phase === 'ok') {
    return (
      <OkLine key="terminal" tray onGone={() => setPhase('idle')}>
        You have the session. The terminal is read-only now.
      </OkLine>
    )
  }
  if (!inTerminal) return null
  return (
    <NoticeLine
      key="terminal"
      tray
      icon={<Icon name="lock" size="sm" className="pd-muted pier-ic-14" />}
      actions={
        <ActionButton
          label="Take over"
          busyLabel="Taking over"
          busy={phase === 'busy'}
          onClick={async () => {
            setPhase('busy')
            setPhase(Option.isSome(await takeOver({ payload: { threadId } })) ? 'ok' : 'idle')
          }}
        />
      }
    >
      Open in pi in a terminal. Read-only here.
    </NoticeLine>
  )
}

/**
 * The model's local server did not answer the latest turn: Retry runs the turn again once it is back, or another model
 * answers this turn alone. The tray says the server is back once it answers.
 */
function useProviderTray(threadId: ThreadId, status: ThreadMeta['status'], failure: TurnFailure | null) {
  const retry = useCommand(command.retry)
  const settings = Option.getOrNull(AsyncResult.value(useAtomValue(modelSettingsAtom)))
  const down = failure?._tag === 'Unreachable' ? failure : null
  // The failure a retry answers: another one means it failed again, and none once the turn ends means the server
  // answered.
  const [retrying, setRetrying] = useState<{ readonly provider: Provider; readonly failure: string } | null>(null)
  const [back, setBack] = useState<string | null>(null)
  const connected =
    settings?.providers.find((provider) => provider.id === retrying?.provider.id)?.status === 'connected'

  useEffect(() => {
    if (retrying === null) return
    if (down !== null) {
      if (down.key !== retrying.failure) setRetrying(null)
    } else if (status === 'failed') setRetrying(null)
    else if (status !== 'working' || connected) {
      setBack(retrying.provider.name)
      setRetrying(null)
    }
  }, [retrying, down, connected, status])

  if (back !== null) {
    return (
      <OkLine key="provider" tray onGone={() => setBack(null)}>
        {back} is back
      </OkLine>
    )
  }
  const provider = down?.provider ?? retrying?.provider ?? null
  if (provider === null) return null
  return (
    <NoticeLine
      key="provider"
      tray
      icon={<FailedIcon />}
      actions={
        <>
          <ActionButton
            label="Retry"
            busyLabel="Retrying"
            busy={retrying !== null}
            onClick={async () => {
              setRetrying({ provider, failure: down?.key ?? '' })
              if (Option.isNone(await retry({ payload: { threadId, model: null } }))) setRetrying(null)
            }}
          />
          {down?.fallback == null ? null : (
            <button
              type="button"
              className="pd-btn pd-btn-sm pier-press"
              disabled={retrying !== null}
              onClick={() => {
                const fallback = down.fallback
                if (fallback !== null) void retry({ payload: { threadId, model: fallback } })
              }}
            >
              Use {down.fallback.name} for this turn
            </button>
          )}
        </>
      }
    >
      {provider.name} not responding at <span className="pd-mono pier-mono-12">{provider.address}</span>
    </NoticeLine>
  )
}
