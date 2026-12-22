import { useAtomMount } from '@effect/atom-react'
import type { AsyncResult, Atom } from 'effect/reactivity'
import { Slot, usePathname } from 'expo-router'
import { useRef, useState } from 'react'
import { modelSettingsAtom } from '../../state/atoms.ts'
import { mcpAtom } from '../../state/mcp.ts'
import { installedAtom } from '../../state/packages.ts'
import { remotesAtom } from '../../state/remote.ts'
import { UPDATES_PATH, updatesAtom } from '../../state/updates.ts'
import { useArrival, useWindowReady } from '../../ui/arrival.ts'
import { type GlyphName, Icon } from '../../ui/glyphs.tsx'
import { AppLink } from '../../ui/links.tsx'
import { TrafficLights } from '../../ui/Sidebar.tsx'
import { UpdatesNavMeta } from '../../ui/UpdateCard.tsx'

type Page = {
  readonly label: string
  readonly href: string
  readonly icon: GlyphName
  readonly terms: string
  /** What the page shows. */
  readonly content: Atom.Atom<AsyncResult.AsyncResult<unknown, unknown>>
}

const PAGES: readonly Page[] = [
  {
    label: 'Models',
    href: '/settings/models',
    icon: 'model',
    terms: 'models default model thinking level auto rules providers sign in context',
    content: modelSettingsAtom,
  },
  {
    label: 'Updates',
    href: '/settings/updates',
    icon: 'updates',
    terms: 'updates version pi pier upgrade packages catalog',
    content: updatesAtom,
  },
  {
    label: 'Packages',
    href: '/settings/packages',
    icon: 'packages',
    terms: 'packages extensions skills prompts themes install marketplace plugins claude code copilot npm',
    content: installedAtom,
  },
  {
    label: 'MCP',
    href: '/settings/mcp',
    icon: 'mcp',
    terms: 'mcp servers tools exposure direct codemode deferred pier server bridge calls',
    content: mcpAtom,
  },
  {
    label: 'Remotes',
    href: '/settings/remotes',
    icon: 'inspector',
    terms: 'remotes ssh machines servers tunnel hosts',
    content: remotesAtom,
  },
]

export default function SettingsLayout() {
  const pathname = usePathname()
  const frame = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState('')
  useArrival(frame, pathname)
  useWindowReady(PAGES.find((page) => page.href === pathname)?.content ?? modelSettingsAtom)
  // Every page's data, open while the window is, so each page opens with its content.
  useAtomMount(modelSettingsAtom)
  useAtomMount(installedAtom)
  useAtomMount(mcpAtom)
  useAtomMount(remotesAtom)
  const words = query
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
  const shown = PAGES.filter((page) =>
    words.every((word) => `${page.label} ${page.terms}`.toLowerCase().includes(word)),
  )
  return (
    <div ref={frame} className="pd-window pier-fill">
      <nav className="pd-sidebar" aria-label="Settings">
        <div className="pd-traffic" data-pier-drag="">
          <TrafficLights />
        </div>
        <label className="pd-side-search">
          <Icon name="search" size="sm" />
          <span className="pd-sr">Search settings</span>
          <input
            type="search"
            placeholder="Search settings"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </label>
        <div className="pd-nav">
          <div className="pd-nav-label">pi</div>
          {shown.map((page) => (
            <AppLink key={page.href} className="pd-nav-item" href={page.href} current={pathname === page.href}>
              <Icon name={page.icon} />
              <span className="pd-nav-text">{page.label}</span>
              {page.href === UPDATES_PATH ? <UpdatesNavMeta /> : null}
            </AppLink>
          ))}
          {shown.length === 0 ? <p className="pier-list-empty">No matches</p> : null}
        </div>
      </nav>
      <div className="pd-panels">
        <main className="pd-panel">
          <div className="pier-scroll">
            <div className="pier-settings-page">
              <Slot />
            </div>
          </div>
        </main>
      </div>
    </div>
  )
}
