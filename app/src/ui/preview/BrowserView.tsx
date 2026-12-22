import type { TargetView, ThreadId } from '@pier/protocol'
import { type FormEvent, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { shellCdp } from '../../state/preview.ts'
import { Icon } from '../glyphs.tsx'
import * as pool from './builtinPool.ts'
import { FrameImage, useFrameInput } from './FrameImage.tsx'

/**
 * The app's open menus and dialogs, such as the Preview picker and the search palette: the webview layer sits over the
 * whole app, so one that opens over the page shows only through a hole cut for it. The hole takes in its hairline ring.
 */
function popoverHoles(): readonly pool.Hole[] {
  return [...document.querySelectorAll('[role="menu"], [role="dialog"]')].map((popover) => {
    const { left, top, width, height } = popover.getBoundingClientRect()
    const radius = Number.parseFloat(getComputedStyle(popover).borderTopLeftRadius) || 0
    return { left: left - 1, top: top - 1, width: width + 2, height: height + 2, radius: radius + 1 }
  })
}

/** `localhost:5173/mailbox` for `http://localhost:5173/mailbox`. */
export function shortUrl(url: string): string {
  return url.replace(/^[a-z]+:\/\//i, '').replace(/\/$/, '')
}

/** `localhost:5173` for `http://localhost:5173/mailbox`. */
export function hostOf(url: string): string {
  return shortUrl(url).split('/')[0] ?? url
}

/** A Chromium browser or Safari on the Mac: the address of its page over its frames. */
export function RemoteBrowserView({ threadId, view }: { readonly threadId: ThreadId; readonly view: TargetView }) {
  const { target, state, holder } = view
  const page = state._tag === 'On' ? state.page : null
  const chromium = target._tag === 'Chromium'
  const input = useFrameInput(threadId, target.id)
  return (
    <>
      <div className="pd-fold pv-toolbar-fold" data-open={page !== null}>
        <div>
          <div className="pv-toolbar">
            <input
              className="pv-address"
              aria-label="Address"
              readOnly
              value={page === null ? '' : shortUrl(page.url)}
              title={page?.url}
            />
          </div>
        </div>
      </div>
      <div className="pv-page" data-loading={page?.loading === true ? '' : undefined}>
        {/* The frames keep retrying under a failure, so the view recovers once the browser answers. */}
        <FrameImage
          threadId={threadId}
          target={target.id}
          onInput={chromium && holder !== 'agent' ? input.send : null}
          fit="contain"
          resize={chromium}
          label={`${chromium ? target.name : 'Safari'} page`}
        />
        {state._tag === 'Failed' ? <p className="pv-page-note pv-failed">{state.message}</p> : null}
        {input.failure === null ? null : <p className="pv-frame-error">{input.failure.message}</p>}
      </div>
    </>
  )
}

/**
 * The in-app browser: a toolbar over the thread's webview, which the pool places over the page area, and its tabs
 * once there is more than one.
 */
export function BuiltinView({
  threadId,
  view,
  profile,
}: {
  readonly threadId: ThreadId
  readonly view: TargetView
  /** The thread's project, whose cookies and storage the in-app browser keeps apart from other projects. */
  readonly profile: string
}) {
  if (shellCdp() === null) {
    return (
      <div className="pv-page">
        <p className="pv-page-note">Desktop app only</p>
      </div>
    )
  }
  return <Webview threadId={threadId} blocked={view.holder === 'agent'} profile={profile} />
}

function Webview({
  threadId,
  blocked,
  profile,
}: {
  readonly threadId: ThreadId
  readonly blocked: boolean
  readonly profile: string
}) {
  useSyncExternalStore(pool.subscribe, pool.snapshot)
  const tabs = pool.viewOf(threadId)
  const area = useRef<HTMLDivElement>(null)
  const current = tabs?.tabs[tabs.active] ?? null
  const [address, setAddress] = useState<string | null>(null)

  useEffect(() => {
    pool.open(threadId, profile)
  }, [threadId, profile])

  // The webview follows the page area while the panel moves and resizes.
  useEffect(() => {
    let frame = 0
    const follow = () => {
      const element = area.current
      if (element !== null) {
        const { left, top, width, height } = element.getBoundingClientRect()
        pool.place(threadId, width > 0 && height > 0 ? { left, top, width, height } : null, blocked, popoverHoles())
      }
      frame = requestAnimationFrame(follow)
    }
    follow()
    return () => {
      cancelAnimationFrame(frame)
      pool.place(threadId, null, false, [])
    }
  }, [threadId, blocked])

  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    if (address === null || address.trim() === '') return
    const typed = address.trim()
    pool.act(threadId, 'loadURL', /^[a-z]+:\/\//i.test(typed) ? typed : `http://${typed}`)
    setAddress(null)
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur()
  }

  const url = current === null || current.url === 'about:blank' ? '' : current.url
  return (
    <>
      <div className="pd-fold pv-tabs-fold" data-open={(tabs?.tabs.length ?? 0) > 1}>
        <div>
          <div className="pv-tabs" role="tablist" aria-label="Pages">
            {(tabs?.tabs ?? []).map((tab, index) => (
              <div key={tab.key} className="pv-tab pd-fade">
                <button
                  type="button"
                  role="tab"
                  className="pv-tab-title"
                  aria-selected={index === tabs?.active}
                  title={tab.url}
                  onClick={() => pool.selectTab(threadId, index)}
                >
                  {tab.title || (tab.url === 'about:blank' ? 'New tab' : shortUrl(tab.url))}
                </button>
                <button
                  type="button"
                  className="pd-btn pd-btn-icon pv-tab-close"
                  aria-label="Close tab"
                  onClick={() => pool.closeTab(threadId, index)}
                >
                  <Icon name="close" size="xs" />
                </button>
              </div>
            ))}
          </div>
        </div>
      </div>
      <form className="pv-toolbar" onSubmit={onSubmit}>
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Back"
          onClick={() => pool.act(threadId, 'goBack')}
        >
          <Icon name="chevron-left" size="sm" />
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Forward"
          onClick={() => pool.act(threadId, 'goForward')}
        >
          <Icon name="chevron-right" size="sm" />
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Reload"
          onClick={() => pool.act(threadId, 'reload')}
        >
          <Icon name="reload" size="sm" />
        </button>
        <input
          className="pv-address"
          aria-label="Address"
          value={address ?? shortUrl(url)}
          placeholder="Address"
          spellCheck={false}
          onFocus={(event) => {
            const field = event.currentTarget
            setAddress(url)
            // Selects the full address once it replaces the short one.
            requestAnimationFrame(() => field.select())
          }}
          onChange={(event) => setAddress(event.target.value)}
          onBlur={() => setAddress(null)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') event.currentTarget.blur()
          }}
        />
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="New tab"
          onClick={() => pool.openTab(threadId, profile, 'about:blank')}
        >
          <Icon name="plus" size="sm" />
        </button>
      </form>
      <div ref={area} className="pv-page" data-blocked={blocked ? '' : undefined} />
    </>
  )
}
