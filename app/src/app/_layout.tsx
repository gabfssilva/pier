import '../design/tokens.css'
import '../design/bundle.css'
import '../ui/app.css'
import { RegistryProvider, useAtomValue } from '@effect/atom-react'
import { AsyncResult } from 'effect/reactivity'
import { Slot } from 'expo-router'
import { connection, inDesktopShell } from '../state/connection.ts'
import { interAtom } from '../ui/fonts.ts'
import { NoticePanel } from '../ui/Shell.tsx'

if (inDesktopShell) document.documentElement.classList.add('pier-desktop')

export default function RootLayout() {
  return (
    <RegistryProvider>
      <Root />
    </RegistryProvider>
  )
}

function Root() {
  const fonts = useAtomValue(interAtom)
  if (AsyncResult.isInitial(fonts)) return null
  return connection === null ? (
    <div className="pd-window pier-fill">
      <div className="pd-panels">
        <NoticePanel>
          No host is configured. Open pier from the desktop app, or set EXPO_PUBLIC_PIER_URL and EXPO_PUBLIC_PIER_TOKEN.
        </NoticePanel>
      </div>
    </div>
  ) : (
    <Slot />
  )
}
