import { useAtomSet, useAtomValue } from '@effect/atom-react'
import { type ReactNode, useState } from 'react'
import { failureAtom, sidebarOpenAtom } from '../state/atoms.ts'
import { Icon } from './glyphs.tsx'
import { usePresence } from './presence.ts'

/** A panel holding one quiet sentence in place of content that isn't there yet. */
export function NoticePanel({ children }: { readonly children: string }) {
  return (
    <main className="pd-panel">
      <CollapsedHeader />
      <div className="pier-notice">{children}</div>
    </main>
  )
}

/** A header holding only the button that brings the sidebar back, for a page that has no header of its own. */
export function CollapsedHeader() {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  return sidebarOpen ? null : (
    <header className="pd-header pier-collapsed-head" data-pier-drag="">
      <ShowSidebar />
    </header>
  )
}

/** The button that brings the sidebar back, first in a header while the sidebar is collapsed. */
export function ShowSidebar() {
  const setOpen = useAtomSet(sidebarOpenAtom)
  return (
    <button
      type="button"
      className="pd-btn pd-btn-icon pd-fade"
      aria-label="Show sidebar"
      onClick={() => setOpen(true)}
    >
      <Icon name="sidebar" />
    </button>
  )
}

/** The last command that failed, in a line where the user is working. It rises in and drops away with its text. */
export function Failure({ className }: { readonly className: string }): ReactNode {
  const failure = useAtomValue(failureAtom)
  const presence = usePresence(failure !== null)
  const [last, setLast] = useState(failure)
  if (failure !== null && failure !== last) setLast(failure)
  return presence.shown ? (
    <p
      className={`${className} ${presence.leaving ? 'pd-leave' : 'pd-up'}`}
      role="alert"
      onAnimationEnd={presence.onAnimationEnd}
    >
      {failure ?? last}
    </p>
  ) : null
}
