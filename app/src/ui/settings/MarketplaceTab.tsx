import { useAtomValue } from '@effect/atom-react'
import type { MarketplaceKind, MarketplaceListing, MarketplacePlugin } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useState } from 'react'
import { marketplaceAtom, packagesCommand, pluginKey } from '../../state/packages.ts'
import { Icon } from '../glyphs.tsx'
import { Menu, MenuItem, MenuSeparator } from '../Menu.tsx'
import { Busy } from './bits.tsx'
import { describeSettingsFailure, useSettingsCommand } from './command.ts'
import { PluginCard } from './PluginCard.tsx'

const PAGE = 10

/** The Claude Code and Copilot tabs: each plugin of the marketplaces as an import preview. */
export function MarketplaceTab({ kind, query }: { readonly kind: MarketplaceKind; readonly query: string }) {
  const result = useAtomValue(marketplaceAtom(kind))
  return AsyncResult.match(result, {
    onInitial: () => <p className="pier-pkg-note pd-shim">Loading…</p>,
    onFailure: ({ cause }) => <p className="pier-pkg-note">{describeSettingsFailure(cause)}</p>,
    onSuccess: ({ value }) => <Plugins kind={kind} listing={value} query={query} />,
  })
}

function Plugins({
  kind,
  listing,
  query,
}: {
  readonly kind: MarketplaceKind
  readonly listing: MarketplaceListing
  readonly query: string
}) {
  const [market, setMarket] = useState<string | null>(null)
  const [limit, setLimit] = useState(PAGE)
  const [adding, setAdding] = useState(false)
  const removeMarketplace = useSettingsCommand(packagesCommand.removeMarketplace)
  const selected = listing.marketplaces.find((item) => item.name === market) ?? null
  const shown = listing.plugins.filter(
    (plugin) => (selected === null || plugin.ref.marketplace === selected.name) && matches(plugin, query),
  )
  const failed = listing.marketplaces.filter(
    (item) => item.error !== null && (selected === null || item.name === selected.name),
  )

  return (
    <div className="pier-plugins">
      <div className="pier-plugins-head">
        <Menu
          label="Marketplace"
          align="end"
          trigger={(props) => (
            <button type="button" className="pier-market-pick" {...props}>
              {listing.loading ? (
                <Busy label={selected?.name ?? 'All marketplaces'} />
              ) : (
                (selected?.name ?? 'All marketplaces')
              )}
              <Icon name="caret-down" size="xs" />
            </button>
          )}
        >
          <MenuItem checked={selected === null} meta={String(listing.plugins.length)} onSelect={() => setMarket(null)}>
            All marketplaces
          </MenuItem>
          {listing.marketplaces.map((item) => (
            <MenuItem
              key={item.name}
              checked={selected?.name === item.name}
              meta={item.error === null ? String(item.plugins) : 'failed'}
              onSelect={() => {
                setMarket(item.name)
                setLimit(PAGE)
              }}
            >
              {item.name}
            </MenuItem>
          ))}
          <MenuSeparator />
          <MenuItem onSelect={() => setAdding(true)}>Add marketplace…</MenuItem>
          {selected?.removable === true ? (
            <MenuItem
              onSelect={() =>
                void removeMarketplace({ payload: { kind, name: selected.name } }).then((done) => {
                  if (Option.isSome(done)) setMarket(null)
                })
              }
            >
              Remove {selected.name}
            </MenuItem>
          ) : null}
        </Menu>
      </div>
      {adding ? <AddMarketplace kind={kind} onClose={() => setAdding(false)} /> : null}
      {failed.map((item) => (
        <p key={item.name} className="pier-pkg-error pd-up">
          Could not read {item.name}: {item.error}
        </p>
      ))}
      {shown.slice(0, limit).map((plugin) => (
        <PluginCard key={pluginKey(plugin.ref)} plugin={plugin} />
      ))}
      {shown.length > limit ? (
        <button type="button" className="pd-btn pd-btn-secondary pier-more" onClick={() => setLimit(limit + PAGE)}>
          Show more
        </button>
      ) : null}
      {shown.length === 0 && !listing.loading ? <p className="pier-pkg-note">No matches</p> : null}
    </div>
  )
}

function AddMarketplace({ kind, onClose }: { readonly kind: MarketplaceKind; readonly onClose: () => void }) {
  const add = useSettingsCommand(packagesCommand.addMarketplace)
  const [source, setSource] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit() {
    setBusy(true)
    const done = await add({ payload: { kind, source: source.trim() } })
    setBusy(false)
    if (Option.isSome(done)) onClose()
  }

  return (
    <form
      className="pd-card pier-source pd-up"
      onSubmit={(event) => {
        event.preventDefault()
        if (source.trim() !== '' && !busy) void submit()
      }}
    >
      <label className="pd-field pier-grow">
        <span className="pd-sr">Marketplace</span>
        <input
          // biome-ignore lint/a11y/noAutofocus: the form opens from a menu item, to be typed into at once
          autoFocus
          placeholder="owner/repo"
          value={source}
          onChange={(event) => setSource(event.target.value)}
        />
      </label>
      {busy ? (
        <Busy label="Adding" />
      ) : (
        <>
          <button type="button" className="pd-btn" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="pd-btn pd-btn-primary" disabled={source.trim() === ''}>
            Add marketplace
          </button>
        </>
      )}
    </form>
  )
}

function matches(plugin: MarketplacePlugin, query: string): boolean {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== '')
  const text = `${plugin.ref.plugin} ${plugin.description ?? ''} ${plugin.ref.marketplace}`.toLowerCase()
  return words.every((word) => text.includes(word))
}
