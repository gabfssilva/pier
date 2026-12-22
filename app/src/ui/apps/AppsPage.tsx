import '../apps.css'
import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { AppInfo, AppsBoard } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useRef, useState } from 'react'
import { encode } from 'uqr'
import { appCommand, appHref, appsAtom, appUrl, useAppCommand } from '../../state/apps.ts'
import { failureAtom, sidebarOpenAtom } from '../../state/atoms.ts'
import { Icon, Square } from '../glyphs.tsx'
import { AppLink, newThreadHref } from '../links.tsx'
import { Present } from '../Present.tsx'
import { useChangedSinceMount, usePresence } from '../presence.ts'
import { Failure, ShowSidebar } from '../Shell.tsx'

/** Apps: the apps saved from views or written with pi, and the one picked running in its sandbox. */
export function AppsPage({ appId }: { readonly appId: string | null }) {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  const board = Option.getOrNull(AsyncResult.value(useAtomValue(appsAtom)))
  const apps = board?.apps ?? []
  const selected = apps.find((app) => app.id === appId) ?? apps[0] ?? null
  return (
    <main className="pd-panel">
      <header
        className={sidebarOpen ? 'pd-header pd-header-list' : 'pd-header pd-header-list pier-collapsed-head'}
        data-pier-drag=""
      >
        {sidebarOpen ? null : <ShowSidebar />}
        <h1 className="pd-header-title">Apps</h1>
        {board === null ? null : <HeaderCount value={apps.length} />}
      </header>
      <div className="pier-apps-body">
        <nav className="pier-apps-nav" aria-label="Apps">
          {board !== null && apps.length === 0 ? <p className="pier-apps-empty pd-up">No apps</p> : null}
          <Present items={apps} keyOf={(app) => app.id} enter="pd-up" leave="pd-leave">
            {(app) => <AppRow app={app} current={app.id === selected?.id} />}
          </Present>
        </nav>
        <div className="pier-apps-main">
          {board === null ? null : board.error !== null ? (
            <p className="pier-apps-empty pd-up">{board.error}</p>
          ) : selected === null ? null : (
            <AppCard key={selected.id} board={board} app={selected} />
          )}
        </div>
      </div>
      <Failure className="pier-error" />
    </main>
  )
}

function HeaderCount({ value }: { readonly value: number }) {
  const changed = useChangedSinceMount(value)
  return (
    <span key={value} className={changed ? 'pd-header-count pd-pop' : 'pd-header-count'}>
      {value}
    </span>
  )
}

function AppRow({ app, current }: { readonly app: AppInfo; readonly current: boolean }) {
  return (
    <AppLink className="pier-apps-row" href={appHref(app.id)} current={current}>
      <span className="pier-apps-mark" aria-hidden="true">
        <Square color={app.color} />
      </span>
      <span className="pier-apps-text">
        <span className="pier-apps-row-name">{app.name}</span>
        {app.from === null ? null : <span className="pier-apps-from">From {app.from.title}</span>}
      </span>
    </AppLink>
  )
}

function AppCard({ board, app }: { readonly board: AppsBoard; readonly app: AppInfo }) {
  const open = useAppCommand(appCommand.openInEditor)
  const setFailure = useAtomSet(failureAtom)
  useEffect(() => {
    if (open.failure !== null) setFailure(open.failure)
  }, [open.failure, setFailure])
  const url = appUrl(board, app)
  const [loaded, setLoaded] = useState(false)
  return (
    <section className="pd-card pier-apps-card pd-fade" aria-label={app.name}>
      <div className="pier-apps-head">
        <h2 className="pier-apps-name">{app.name}</h2>
        <span className="pd-tertiary pier-apps-scopes">
          Sandboxed · <span className="pd-mono">{app.scopes.length === 0 ? 'no scopes' : app.scopes.join(', ')}</span>
        </span>
        <span className="pd-spacer" />
        <AppLink className="pd-btn pier-apps-ghost" href={newThreadHref(app.folder)}>
          Edit with pi
        </AppLink>
        <button
          type="button"
          className="pd-btn pd-btn-secondary"
          disabled={open.busy}
          onClick={() => void open.run({ payload: { id: app.id } })}
        >
          Open in editor
        </button>
        <Install app={app} />
      </div>
      {url === null ? null : (
        // The app's page is on an origin of its own, so it reaches its own server and nothing of pier's.
        <iframe
          className="pier-apps-frame"
          data-loaded={loaded}
          title={app.name}
          src={url}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          referrerPolicy="no-referrer"
          allow=""
          onLoad={() => setLoaded(true)}
        />
      )}
    </section>
  )
}

/** Install on phone: serves the app in the tailnet, then shows its address as a QR code and a link to copy. */
function Install({ app }: { readonly app: AppInfo }) {
  const install = useAppCommand(appCommand.install)
  const [open, setOpen] = useState(false)
  const [address, setAddress] = useState<string | null>(null)
  const presence = usePresence(open)
  const anchor = useRef<HTMLSpanElement>(null)

  useEffect(() => {
    if (!open) return
    function onPointer(event: PointerEvent) {
      const target = event.target
      if (target instanceof Node && anchor.current?.contains(target) !== true) setOpen(false)
    }
    function onKey(event: KeyboardEvent) {
      if (event.key === 'Escape') setOpen(false)
    }
    window.addEventListener('pointerdown', onPointer)
    window.addEventListener('keydown', onKey)
    return () => {
      window.removeEventListener('pointerdown', onPointer)
      window.removeEventListener('keydown', onKey)
    }
  }, [open])

  async function toggle() {
    if (open) return setOpen(false)
    setOpen(true)
    const served = await install.run({ payload: { id: app.id } })
    if (served !== null) setAddress(served)
  }

  return (
    <span ref={anchor} className="pier-apps-install">
      <button
        type="button"
        className="pd-btn pier-apps-ghost pier-apps-phone"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-pressed={open}
        onClick={() => void toggle()}
      >
        <PhoneGlyph />
        Install on phone
      </button>
      {presence.shown ? (
        <div
          role="dialog"
          aria-label="Install on phone"
          className={`pier-apps-pop ${presence.leaving ? 'pd-leave' : 'pd-up'}`}
          onAnimationEnd={presence.onAnimationEnd}
        >
          <div className="pier-apps-qr-row">
            <div className="pier-apps-qr" aria-hidden="true">
              {address === null || install.busy ? <span className="pier-apps-qr-blank" /> : <QrCode text={address} />}
            </div>
            {install.failure === null && !install.busy ? null : (
              <span className="pier-apps-note">{install.failure ?? 'Serving…'}</span>
            )}
          </div>
          {address === null ? null : <CopyField address={address} />}
        </div>
      ) : null}
    </span>
  )
}

function CopyField({ address }: { readonly address: string }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1600)
    return () => clearTimeout(timer)
  }, [copied])
  async function copy() {
    await navigator.clipboard.writeText(address)
    setCopied(true)
  }
  return (
    <div className="pier-apps-link">
      <span className="pd-mono pier-apps-url">{address}</span>
      <button
        type="button"
        className="pd-btn pd-btn-sm pd-btn-icon pier-apps-ghost"
        aria-label={copied ? 'Copied' : 'Copy link'}
        onClick={() => void copy()}
      >
        {copied ? <Icon key="copied" name="check" size="xs" className="pd-pop" /> : <CopyGlyph />}
      </button>
    </div>
  )
}

/** The address as a QR code a phone's camera opens. */
function QrCode({ text }: { readonly text: string }) {
  const { data, size } = encode(text, { ecc: 'M', border: 0 })
  const modules = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])))
  return (
    <svg className="pier-apps-qr-code" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" aria-hidden="true">
      <path d={modules.join('')} />
    </svg>
  )
}

/** The DS has no phone or copy icon; these are the board's. */
function PhoneGlyph() {
  return (
    <svg className="pd-ic pd-ic-sm" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M8.5 2.5h7a2 2 0 0 1 2 2v15a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-15a2 2 0 0 1 2-2zM11 18.5h2" />
    </svg>
  )
}

function CopyGlyph() {
  return (
    <svg className="pd-ic pd-ic-xs" viewBox="0 0 24 24" aria-hidden="true" style={{ strokeWidth: 1.6 }}>
      <path d="M9 9h10.5v10.5H9zM5 15H4.5V4.5H15V5" />
    </svg>
  )
}
