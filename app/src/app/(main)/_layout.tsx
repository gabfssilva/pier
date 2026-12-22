import { useAtomMount, useAtomValue } from '@effect/atom-react'
import { Slot, useGlobalSearchParams, usePathname } from 'expo-router'
import { useEffect, useRef } from 'react'
import { appsAtom } from '../../state/apps.ts'
import { shelfAtom, sidebarAtom, sidebarOpenAtom } from '../../state/atoms.ts'
import { useArrival, useWindowReady } from '../../ui/arrival.ts'
import { InboxNotifier } from '../../ui/inbox/Notifier.tsx'
import { useOpen } from '../../ui/links.tsx'
import { openSettings, Sidebar } from '../../ui/Sidebar.tsx'
import { Palette } from '../../ui/search/Palette.tsx'

export default function MainLayout() {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  const pathname = usePathname()
  const params = useGlobalSearchParams()
  const frame = useRef<HTMLDivElement>(null)
  const open = useOpen()
  useArrival(frame, `${pathname}${JSON.stringify(params)}`)
  useWindowReady(sidebarAtom)
  // The sidebar's other destinations, kept open so each of them opens with its content.
  useAtomMount(shelfAtom('snoozed'))
  useAtomMount(shelfAtom('settled'))
  useAtomMount(appsAtom)

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if (!event.metaKey || event.shiftKey || event.altKey) return
      if (event.key.toLowerCase() === 'n') {
        event.preventDefault()
        open({ href: '/' })
      } else if (event.key === ',') {
        event.preventDefault()
        openSettings()
      }
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [open])

  return (
    <div ref={frame} className="pd-window pier-fill">
      <div className="pier-sidebar-slot" data-open={sidebarOpen} inert={!sidebarOpen}>
        <Sidebar />
      </div>
      <div className="pd-panels">
        <div className="pier-page">
          <Slot />
        </div>
        <Palette />
      </div>
      <InboxNotifier />
    </div>
  )
}
