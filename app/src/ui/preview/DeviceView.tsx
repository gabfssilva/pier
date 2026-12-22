import type { Frame, TargetView, ThreadId, ToolSetup, UserInput } from '@pier/protocol'
import { useCallback, useEffect, useRef, useState } from 'react'
import { previewCommand, usePreviewCommand } from '../../state/preview.ts'
import { StatusIcon } from '../glyphs.tsx'
import { FrameImage, useFrameInput } from './FrameImage.tsx'

/** Bezel and screen of each kind of device, in CSS pixels; the screen's height follows the frames' shape. */
const BODY = {
  ios: { screen: 300, height: 652, pad: 9, bezel: 54, corner: 45 },
  android: { screen: 292, height: 650, pad: 9, bezel: 40, corner: 32 },
} as const

/**
 * A simulator or phone in its bezel, with its state underneath; there too, what it needs installed before it takes
 * input, and why input failed.
 */
export function DeviceView({ threadId, view }: { readonly threadId: ThreadId; readonly view: TargetView }) {
  const { target, state, holder, setup } = view
  const os = target._tag === 'Simulator' ? 'ios' : 'android'
  const body = BODY[os]
  const name = target._tag === 'Simulator' || target._tag === 'Android' ? target.name : ''
  const [shape, setShape] = useState<number | null>(null)
  const stage = useRef<HTMLDivElement>(null)
  const [zoom, setZoom] = useState(1)
  const input = useFrameInput(threadId, target.id)
  const install = usePreviewCommand(previewCommand.install)
  // The input that failed for want of the tool, sent again once an install succeeds, through failed tries.
  const [retry, setRetry] = useState<UserInput | null>(null)
  if (setup === null && retry !== null) setRetry(null)
  const height = Math.round(shape === null ? body.height : body.screen * shape)
  const outer = height + body.pad * 2

  // A short window shrinks the device instead of cutting it off.
  useEffect(() => {
    const element = stage.current
    if (element === null) return
    const observer = new ResizeObserver(([entry]) => {
      if (entry !== undefined) setZoom(Math.min(1, (entry.contentRect.height - 30) / outer))
    })
    observer.observe(element)
    return () => observer.disconnect()
  }, [outer])

  const onFrame = useCallback((frame: Frame) => {
    if (frame.width > 0) setShape(frame.height / frame.width)
  }, [])

  const on = state._tag === 'On'
  const failure = input.failure?.message ?? install.failure
  const onInstall = () => {
    const pending = input.failure?.input ?? retry
    setRetry(pending)
    input.dismiss()
    install.run({ payload: { threadId, target: target.id, retry: pending } })
  }
  return (
    <div ref={stage} className="pv-device-stage">
      <div
        className="pv-device"
        data-os={os}
        style={{
          zoom,
          width: body.screen + body.pad * 2,
          height: outer,
          padding: body.pad,
          borderRadius: body.bezel,
        }}
      >
        <div className="pv-screen" data-on={on ? '' : undefined} style={{ height, borderRadius: body.corner }}>
          <span className={os === 'ios' ? 'pv-island' : 'pv-camera'} aria-hidden="true" />
          <FrameImage
            threadId={threadId}
            target={target.id}
            onInput={on && holder !== 'agent' ? input.send : null}
            fit="cover"
            onFrame={onFrame}
            label={`${name} ${os === 'ios' ? 'simulator' : 'device'}`}
          />
        </div>
      </div>
      <div className="pv-device-caption">
        {state._tag === 'Starting' ? (
          <span key={state._tag} className="pv-setup pd-fade">
            <StatusIcon status="working" className="pier-ic-14" />
            <span className="pd-shim">Booting</span>
          </span>
        ) : state._tag === 'On' ? (
          setup !== null ? (
            <SetupCaption setup={setup} onInstall={onInstall} />
          ) : failure !== null ? (
            <span key={failure} className="pv-failed pd-fade" title={failure}>
              {failure}
            </span>
          ) : state.app === null ? null : (
            <span key={state.app} className="pd-mono pd-tertiary pd-fade">
              {state.app}
            </span>
          )
        ) : state._tag === 'Failed' ? (
          <span key={state.message} className="pv-failed pd-fade" title={state.message}>
            {state.message}
          </span>
        ) : (
          <span className="pd-tertiary pd-fade">Off</span>
        )}
      </div>
    </div>
  )
}

/** What the device needs installed before it takes input: a label and the action that installs it. */
function SetupCaption({ setup, onInstall }: { readonly setup: ToolSetup; readonly onInstall: () => void }) {
  const [copied, setCopied] = useState(false)
  switch (setup._tag) {
    case 'Installable':
      return (
        <span key={setup._tag} className="pv-setup pd-fade">
          <span className="pd-tertiary">Needs {setup.tool}</span>
          <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm" onClick={onInstall}>
            Install
          </button>
        </span>
      )
    case 'Installing':
      return (
        <span key={setup._tag} className="pv-setup pd-fade">
          <StatusIcon status="working" className="pier-ic-14" />
          <span className="pd-shim">Installing {setup.tool}</span>
          <span key={setup.step} className="pd-tertiary pv-setup-step pd-swap">
            {setup.step}
          </span>
        </span>
      )
    case 'Failed':
      return (
        <span key={setup._tag} className="pv-setup pd-fade">
          <span className="pv-failed" title={setup.message}>
            Couldn't install {setup.tool}
          </span>
          <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm" onClick={onInstall}>
            Retry
          </button>
        </span>
      )
    case 'Manual':
      return (
        <span key={setup._tag} className="pv-setup pd-fade">
          <span className="pd-tertiary">{setup.tool} needs Homebrew</span>
          <code className="pd-mono pv-setup-command" title={setup.command}>
            {setup.command}
          </code>
          <button
            type="button"
            className="pd-btn pd-btn-secondary pd-btn-sm"
            onClick={() => {
              void navigator.clipboard.writeText(setup.command).then(() => setCopied(true))
            }}
          >
            <span key={String(copied)} className={copied ? 'pd-swap' : undefined}>
              {copied ? 'Copied' : 'Copy'}
            </span>
          </button>
          <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm" onClick={onInstall}>
            Retry
          </button>
        </span>
      )
  }
}
