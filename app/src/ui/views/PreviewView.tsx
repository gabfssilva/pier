import { useAtom, useAtomValue } from '@effect/atom-react'
import type { ThreadId } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { threadAtom } from '../../state/atoms.ts'
import { previewViewAtom, previewViews, type ThreadView, threadViews } from '../../state/views.ts'
import { ViewSections } from './blocks.tsx'
import { SaveAsApp, type ViewSource } from './ThreadViews.tsx'

/** The views of a thread the Preview tab offers, the one it shows, and how to show another or none. */
export function usePreviewViews(threadId: ThreadId): {
  readonly views: readonly ThreadView[]
  readonly shown: ThreadView | null
  readonly source: ViewSource | null
  readonly show: (key: string | null) => void
} {
  const state = Option.getOrNull(AsyncResult.value(useAtomValue(threadAtom(threadId))))
  const [key, show] = useAtom(previewViewAtom(threadId))
  if (state?._tag !== 'Ready') return { views: [], shown: null, source: null, show }
  const views = previewViews(threadViews(state.view.turns))
  const { meta } = state.view
  return {
    views,
    shown: views.find((view) => view.key === key) ?? null,
    source: { threadId, title: meta.title, color: meta.color },
    show,
  }
}

/** A view in the Preview tab, whose picker names it: Save as app, and one card of its blocks. */
export function PreviewViewPanel({ source, shown }: { readonly source: ViewSource; readonly shown: ThreadView }) {
  const { view } = shown
  return (
    <div className="pier-view-panel" role="tabpanel" aria-label="Preview">
      <div className="pier-view-panel-head">
        <span className="pd-spacer" />
        <SaveAsApp source={source} viewKey={shown.key} view={view} className="pd-btn pd-btn-secondary" />
      </div>
      <ViewSections view={view} />
    </div>
  )
}
