import { useAtomValue } from '@effect/atom-react'
import { sidebarOpenAtom } from '../../state/atoms.ts'
import { TRIGGERS_HREF, WORKFLOWS_HREF } from '../../state/workflows.ts'
import { Icon } from '../glyphs.tsx'
import { AppLink } from '../links.tsx'
import { useChangedSinceMount, usePresence } from '../presence.ts'
import { ShowSidebar } from '../Shell.tsx'

/**
 * The header both tabs share: Workflows and Triggers, each with its count, and the button that opens or closes the
 * box to create one when the list has any; `creating` is null when the button is not there.
 */
export function Tabs({
  current,
  workflows,
  triggers,
  creating,
  onCreating,
}: {
  readonly current: 'workflows' | 'triggers'
  readonly workflows: number | null
  readonly triggers: number | null
  readonly creating: boolean | null
  readonly onCreating: (creating: boolean) => void
}) {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  return (
    <header
      className={
        sidebarOpen ? 'pd-header pd-header-list wf-head' : 'pd-header pd-header-list wf-head pier-collapsed-head'
      }
      data-pier-drag=""
    >
      {sidebarOpen ? null : <ShowSidebar />}
      <h1 className="pd-sr">{current === 'workflows' ? 'Workflows' : 'Triggers'}</h1>
      <nav className="pd-tabs" aria-label="Workflows sections">
        <AppLink className="pd-tab" href={WORKFLOWS_HREF} current={current === 'workflows'}>
          Workflows <Count value={workflows} />
        </AppLink>
        <AppLink className="pd-tab" href={TRIGGERS_HREF} current={current === 'triggers'}>
          Triggers <Count value={triggers} />
        </AppLink>
      </nav>
      <span className="pd-spacer" />
      <NewButton creating={creating} onCreating={onCreating} />
    </header>
  )
}

function NewButton({
  creating,
  onCreating,
}: {
  readonly creating: boolean | null
  readonly onCreating: (creating: boolean) => void
}) {
  const presence = usePresence(creating !== null)
  const appeared = useChangedSinceMount(creating !== null)
  const open = creating === true
  const motion = presence.leaving ? ' pd-leave' : appeared ? ' pd-fade' : ''
  return presence.shown ? (
    <button
      type="button"
      className={`pd-btn pd-btn-secondary pd-btn-sm${motion}`}
      aria-expanded={open}
      onClick={() => onCreating(!open)}
      onAnimationEnd={presence.onAnimationEnd}
    >
      <span key={String(open)} className="wf-new-label pd-swap">
        {open ? (
          'Cancel'
        ) : (
          <>
            <Icon name="plus" size="sm" />
            New
          </>
        )}
      </span>
    </button>
  ) : null
}

function Count({ value }: { readonly value: number | null }) {
  const changed = useChangedSinceMount(value)
  return value === null ? null : (
    <span key={value} className={changed ? 'pd-tab-count pd-pop' : 'pd-tab-count'}>
      {value}
    </span>
  )
}
