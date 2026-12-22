import '../settings.css'
import { useState } from 'react'
import { Icon } from '../glyphs.tsx'
import { Segmented } from '../Segmented.tsx'
import { Failure } from '../Shell.tsx'
import { GalleryTab } from './GalleryTab.tsx'
import { InstalledTab } from './InstalledTab.tsx'
import { MarketplaceTab } from './MarketplaceTab.tsx'

type Tab = 'installed' | 'gallery' | 'claude' | 'copilot'

const TABS: readonly { readonly value: Tab; readonly label: string; readonly placeholder: string }[] = [
  { value: 'installed', label: 'Installed', placeholder: 'Search installed packages' },
  { value: 'gallery', label: 'pi packages', placeholder: 'Search pi packages' },
  { value: 'claude', label: 'Claude Code', placeholder: 'Search Claude Code plugins' },
  { value: 'copilot', label: 'Copilot', placeholder: 'Search Copilot plugins' },
]

/** Settings · Packages, from the Extensions board. */
export function PackagesPage() {
  const [tab, setTab] = useState<Tab>('installed')
  const [query, setQuery] = useState('')
  const placeholder = TABS.find((item) => item.value === tab)?.placeholder ?? ''
  return (
    <>
      <header className="pier-page-head">
        <h1 className="pier-page-title">Packages</h1>
      </header>
      <Failure className="pier-new-error" />
      <div className="pier-pkg">
        <div className="pier-pkg-bar">
          <Segmented
            label="Source"
            options={TABS}
            value={tab}
            onChange={(next) => {
              setTab(next)
              setQuery('')
            }}
          />
          <span className="pier-grow" />
          <label className="pd-field pier-pkg-search">
            <Icon name="search" size="xs" />
            <span className="pd-sr">Search packages</span>
            <input
              type="search"
              placeholder={placeholder}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        </div>
        <div key={tab} className="pd-up">
          {tab === 'installed' ? <InstalledTab query={query} onInstalled={() => setQuery('')} /> : null}
          {tab === 'gallery' ? <GalleryTab query={query} /> : null}
          {tab === 'claude' || tab === 'copilot' ? <MarketplaceTab kind={tab} query={query} /> : null}
        </div>
      </div>
    </>
  )
}
