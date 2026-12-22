import type { ModelSettings, ProviderStatus, ThreadModel } from '@pier/protocol'
import { type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react'
import { type ModelChoice, type ModelGroup, modelMenu, openGroup, sameModel } from '../state/models.ts'
import { Icon } from './glyphs.tsx'
import { MenuItem, MenuLabel, MenuSeparator } from './Menu.tsx'
import { Present } from './Present.tsx'
import { useChangedSinceMount } from './presence.ts'
import { openSettings } from './Sidebar.tsx'

const ROW = 32
const MAX_ROWS = 10
const HOVER_INTENT_MS = 80

/**
 * The inside of the model menu. Browsing, the providers that are up sit on the left, below the routers, and the
 * highlighted one's models on the right. While the filter has text, the matches of every provider take both panes,
 * grouped by provider.
 */
export function ModelPicker({
  settings,
  selected,
  onPick,
}: {
  readonly settings: ModelSettings
  readonly selected: ThreadModel['selected']
  readonly onPick: (choice: ModelChoice) => void
}) {
  const browse = modelMenu(settings, selected, '')
  const [query, setQuery] = useState('')
  // Each highlight gets its own key, so the pane coming back after another one fades in again.
  const [open, setOpen] = useState(() => ({ id: openGroup(browse, selected?.ref ?? null), seq: 0 }))
  const root = useRef<HTMLDivElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const hover = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(hover.current), [])

  const found = query.trim() === '' ? null : modelMenu(settings, selected, query)
  const group = browse.groups.find((candidate) => candidate.provider === open.id) ?? browse.groups[0] ?? null
  const rows = Math.min(
    MAX_ROWS,
    Math.max(browse.routers.length + browse.groups.length, ...browse.groups.map((each) => each.models.length)),
  )
  const height = rows * ROW + 8
  // Browsing fades back in after a filter is cleared, not when the menu opens.
  const swapped = useChangedSinceMount(found === null)

  function highlight(id: string) {
    clearTimeout(hover.current)
    setOpen((current) => (current.id === id ? current : { id, seq: current.seq + 1 }))
  }

  function item(choice: ModelChoice, status: ProviderStatus | null) {
    return (
      <MenuItem
        key={`${choice.ref.provider}/${choice.ref.id}`}
        checked={sameModel(selected?.ref ?? null, choice.ref)}
        onSelect={() => onPick(choice)}
        onKeyDown={onKeyDown}
        meta={choice.info?.virtual === true ? 'router' : unavailable(status)}
      >
        {choice.name}
      </MenuItem>
    )
  }

  /** The options of the pane on the right: the models of the highlighted provider, or the matches. */
  function modelOptions(): readonly HTMLElement[] {
    return options(
      root.current?.querySelector('.pier-model-picker-models > :not(.pier-pane-out) > [data-pane]') ?? null,
    )
  }

  function onKeyDown(event: KeyboardEvent<HTMLElement>) {
    const target = event.target
    const pane = target instanceof HTMLElement ? target.closest<HTMLElement>('[data-pane]') : null
    if (!(target instanceof HTMLElement) || pane === null) return
    const providers = pane.dataset.pane === 'providers'
    const move = (to: HTMLElement | null | undefined) => {
      event.preventDefault()
      event.stopPropagation()
      to?.focus()
    }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const items = options(pane)
      const at = items.indexOf(target)
      if (event.key === 'ArrowUp' && at <= 0) move(filter.current)
      else move(items[Math.min(items.length - 1, at + (event.key === 'ArrowDown' ? 1 : -1))])
    } else if (providers && (event.key === 'ArrowRight' || (event.key === 'Enter' && target.dataset.provider))) {
      const models = modelOptions()
      move(models.find((option) => option.getAttribute('aria-checked') === 'true') ?? models[0])
    } else if (!providers && event.key === 'ArrowLeft' && found === null) {
      move(root.current?.querySelector<HTMLElement>('[data-pane="providers"] [aria-expanded="true"]'))
    } else if (event.key.length === 1 && event.key !== ' ' && !event.metaKey && !event.ctrlKey && !event.altKey) {
      filter.current?.focus()
    }
  }

  return (
    <div ref={root}>
      <label className="pd-field pier-menu-filter">
        <Icon name="search" size="sm" />
        <span className="pd-sr">Filter models</span>
        <input
          ref={filter}
          value={query}
          placeholder="Filter models"
          onChange={(event) => setQuery(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Escape') return
            event.stopPropagation()
            if (event.key === 'ArrowDown') {
              event.preventDefault()
              const first =
                found === null
                  ? root.current?.querySelector<HTMLElement>('[data-pane="providers"] [aria-expanded="true"]')
                  : modelOptions()[0]
              first?.focus()
            } else if (event.key === 'Enter' && found !== null) {
              event.preventDefault()
              modelOptions()[0]?.click()
            }
          }}
        />
      </label>
      {found === null ? (
        <div
          key="browse"
          className={swapped ? 'pier-model-picker-body pier-pane-in' : 'pier-model-picker-body'}
          style={{ height }}
        >
          <div className="pier-model-picker-providers" data-pane="providers">
            {browse.routers.map((choice) => item(choice, null))}
            {browse.groups.map((each) => (
              <button
                key={each.provider}
                type="button"
                role="menuitem"
                tabIndex={-1}
                aria-expanded={each === group}
                data-provider={each.provider}
                className="pier-menu-item pier-model-picker-provider"
                onFocus={() => highlight(each.provider)}
                onKeyDown={onKeyDown}
                onClick={() => highlight(each.provider)}
                onPointerEnter={(event) => {
                  // Focus follows the pointer, so the keys keep working once the pane that had it is gone.
                  const row = event.currentTarget
                  clearTimeout(hover.current)
                  hover.current = setTimeout(() => row.focus(), HOVER_INTENT_MS)
                }}
                onPointerLeave={() => clearTimeout(hover.current)}
              >
                <span className="pier-menu-text">{each.name}</span>
                <span className="pier-menu-meta">{unavailable(each.status) ?? each.models.length}</span>
              </button>
            ))}
          </div>
          <div className="pier-model-picker-models">
            <Present
              items={group === null ? [] : [{ group, key: `${group.provider}:${open.seq}` }]}
              keyOf={(entry) => entry.key}
              enter="pier-pane-in"
              leave="pier-pane-out"
            >
              {({ group: shown }) => <Pane>{shown.models.map((choice) => item(choice, shown.status))}</Pane>}
            </Present>
          </div>
        </div>
      ) : (
        <div key="found" className="pier-model-picker-body pier-model-picker-found pier-pane-in" style={{ height }}>
          <div className="pier-model-picker-models">
            <div>
              <Pane>
                {found.routers.map((choice) => item(choice, null))}
                {found.groups.map((each, index) => (
                  <Matches key={each.provider} group={each} first={index === 0 && found.routers.length === 0}>
                    {each.models.map((choice) => item(choice, each.status))}
                  </Matches>
                ))}
                {found.routers.length + found.groups.length === 0 ? <MenuLabel>No models match</MenuLabel> : null}
              </Pane>
            </div>
          </div>
        </div>
      )}
      {browse.anyUp ? null : (
        <>
          <MenuSeparator />
          <MenuItem lead={<Icon name="settings" size="sm" />} onSelect={openSettings}>
            Connect a provider in Settings → Models
          </MenuItem>
        </>
      )}
    </div>
  )
}

/** A scrolling list of models that opens with the selected one in the middle. */
function Pane({ children }: { readonly children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const pane = ref.current
    const checked = pane?.querySelector<HTMLElement>('[aria-checked="true"]')
    if (pane == null || checked == null) return
    pane.scrollTop = checked.offsetTop - (pane.clientHeight - checked.offsetHeight) / 2
  }, [])
  return (
    <div ref={ref} className="pier-model-picker-pane" data-pane="models">
      {children}
    </div>
  )
}

function Matches({
  group,
  first,
  children,
}: {
  readonly group: ModelGroup
  readonly first: boolean
  readonly children: ReactNode
}) {
  return (
    <>
      {first ? null : <MenuSeparator />}
      <div className="pier-model-group">
        <MenuLabel>{group.name}</MenuLabel>
        {children}
      </div>
    </>
  )
}

/** Why a model can't be called now, for the selected model of a provider that is down. */
function unavailable(status: ProviderStatus | null): string | undefined {
  switch (status) {
    case 'connected':
    case 'signed-in':
      return undefined
    case 'not-running':
      return 'Not running'
    case 'signed-out':
      return 'Signed out'
    case null:
      return 'Unavailable'
  }
}

function options(pane: Element | null): readonly HTMLElement[] {
  return pane === null ? [] : [...pane.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemradio"]')]
}
