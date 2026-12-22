import { useAtomValue } from '@effect/atom-react'
import { type TargetView, type ThreadId, targetLabel } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { Fragment, useState } from 'react'
import { previewAtom, previewCommand, shellCdp, usePreviewCommand } from '../../state/preview.ts'
import type { ThreadView } from '../../state/views.ts'
import '../preview.css'
import { Chevron, type GlyphName, Icon } from '../glyphs.tsx'
import { Menu, MenuItem, MenuSeparator } from '../Menu.tsx'
import { PreviewViewPanel, usePreviewViews } from '../views/PreviewView.tsx'
import { BuiltinView, hostOf, RemoteBrowserView } from './BrowserView.tsx'
import { DeviceView } from './DeviceView.tsx'

/**
 * One thing the Preview tab can show: a browser or device of the host's, or a view pi made in the thread. Other kinds
 * of content join the picker as further cases.
 */
type Entry =
  | { readonly _tag: 'Target'; readonly id: string; readonly view: TargetView }
  | { readonly _tag: 'View'; readonly id: string; readonly view: ThreadView }

type Kind = 'browser' | 'device' | 'view'

const KINDS: readonly Kind[] = ['browser', 'device', 'view']

/** The thread's entries, the one shown, and how to show another. */
function usePreview(threadId: ThreadId) {
  const state = Option.getOrNull(AsyncResult.value(useAtomValue(previewAtom(threadId))))
  const select = usePreviewCommand(previewCommand.select)
  const views = usePreviewViews(threadId)
  const entries: readonly Entry[] = [
    ...(state?.targets ?? []).map((view): Entry => ({ _tag: 'Target', id: view.target.id, view })),
    ...views.views.map((view): Entry => ({ _tag: 'View', id: `view:${view.key}`, view })),
  ]
  const shown = views.shown === null ? (state?.selected ?? null) : `view:${views.shown.key}`
  const current = entries.find((entry) => entry.id === shown) ?? entries[0] ?? null
  function choose(entry: Entry) {
    if (entry._tag === 'View') return views.show(entry.view.key)
    views.show(null)
    select.run({ payload: { threadId, target: entry.id } })
  }
  return { entries, current, choose, source: views.source }
}

/** The Preview tab of the inspector: the live view of what the picker in its header shows, and who is using it. */
export function PreviewTab({ threadId }: { readonly threadId: ThreadId }) {
  const { current, source } = usePreview(threadId)
  if (current?._tag === 'View' && source !== null) return <PreviewViewPanel source={source} shown={current.view} />
  return (
    <div className="pv-panel" role="tabpanel" aria-label="Preview">
      {current?._tag === 'Target' ? (
        <>
          <div key={`stage:${current.id}`} className="pv-stage pier-pane-in">
            <TargetBody threadId={threadId} view={current.view} />
          </div>
          <LockBar key={`lock:${current.id}`} threadId={threadId} view={current.view} />
        </>
      ) : null}
    </div>
  )
}

/** What the Preview tab shows, named for what it is, and the menu of everything it can show. */
export function PreviewPicker({ threadId }: { readonly threadId: ThreadId }) {
  const { entries, current, choose } = usePreview(threadId)
  if (current === null) return null
  return (
    <Menu
      label="Preview"
      align="end"
      className="pv-picker-menu"
      trigger={(props) => (
        <button type="button" className="pier-picker pv-picker" {...props}>
          <Icon name={ICONS[kindOf(current)]} size="sm" />
          <span key={current.id} className="pv-picker-name pd-fade">
            {nameOf(current)}
          </span>
          <Chevron className="pier-caret" />
        </button>
      )}
    >
      {KINDS.map((kind) => entries.filter((entry) => kindOf(entry) === kind))
        .filter((group) => group.length > 0)
        .map((group, index) => (
          <Fragment key={group.map((entry) => entry.id).join()}>
            {index > 0 ? <MenuSeparator /> : null}
            {group.map((entry) => {
              const meta = metaOf(entry)
              return (
                <MenuItem
                  key={entry.id}
                  checked={entry.id === current.id}
                  lead={<Icon name={ICONS[kindOf(entry)]} size="sm" />}
                  onSelect={() => choose(entry)}
                  {...(meta === null ? {} : { meta })}
                >
                  {nameOf(entry)}
                </MenuItem>
              )
            })}
          </Fragment>
        ))}
    </Menu>
  )
}

const ICONS = { browser: 'globe', device: 'phone', view: 'apps' } as const satisfies Record<Kind, GlyphName>

function kindOf(entry: Entry): Kind {
  if (entry._tag === 'View') return 'view'
  const tag = entry.view.target._tag
  return tag === 'Simulator' || tag === 'Android' ? 'device' : 'browser'
}

function nameOf(entry: Entry): string {
  return entry._tag === 'View' ? (entry.view.view.title ?? 'View') : targetLabel(entry.view.target)
}

/** The state of a target, as the menu shows it beside its name. */
function metaOf(entry: Entry): string | null {
  if (entry._tag === 'View') return null
  const { target, state } = entry.view
  if (target._tag === 'Builtin') return shellCdp() === null ? 'Desktop app only' : null
  const device = target._tag === 'Simulator' || target._tag === 'Android'
  switch (state._tag) {
    case 'Off':
      return null
    case 'Starting':
      return device ? 'Booting' : 'Opening'
    case 'On':
      return device ? 'Booted' : state.page === null ? null : hostOf(state.page.url)
    case 'Failed':
      return 'Failed'
  }
}

function TargetBody({ threadId, view }: { readonly threadId: ThreadId; readonly view: TargetView }) {
  const { target } = view
  switch (target._tag) {
    case 'Builtin':
      return <BuiltinView threadId={threadId} view={view} profile={target.profile} />
    case 'Chromium':
    case 'Safari':
      return <RemoteBrowserView threadId={threadId} view={view} />
    case 'Simulator':
    case 'Android':
      return <DeviceView threadId={threadId} view={view} />
  }
}

/**
 * Who has control of the target: pi, with Take control, or the user, with Hand back. It folds away while neither has,
 * and keeps showing the last holder while it folds.
 */
function LockBar({ threadId, view }: { readonly threadId: ThreadId; readonly view: TargetView }) {
  const take = usePreviewCommand(previewCommand.takeControl)
  const handBack = usePreviewCommand(previewCommand.handBack)
  const payload = { payload: { threadId, target: view.target.id } }
  const failure = take.failure ?? handBack.failure
  const [last, setLast] = useState(view.holder)
  if (view.holder !== null && view.holder !== last) setLast(view.holder)
  const holder = view.holder ?? last
  const pill =
    view.holder === null && failure !== null ? (
      <p className="pv-lock pv-lock-error">{failure}</p>
    ) : holder === 'user' ? (
      <div key={holder} className="pv-lock">
        <span>
          <strong>You</strong> have control
        </span>
        <button type="button" className="pd-btn pd-btn-primary pd-btn-sm" onClick={() => handBack.run(payload)}>
          Hand back
        </button>
      </div>
    ) : holder === 'agent' ? (
      <div key={holder} className="pv-lock">
        <span>
          <strong>pi</strong> has control
        </span>
        {view.target._tag === 'Safari' ? (
          <span className="pd-badge">View only</span>
        ) : (
          <button type="button" className="pd-btn pd-btn-primary pd-btn-sm" onClick={() => take.run(payload)}>
            Take control
          </button>
        )}
      </div>
    ) : null
  return (
    <div className="pd-fold pv-lock-fold" data-open={view.holder !== null || failure !== null}>
      <div>{pill}</div>
    </div>
  )
}
