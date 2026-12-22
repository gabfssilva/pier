import { createContext, type KeyboardEvent, type ReactNode, useContext, useEffect, useRef, useState } from 'react'
import { Icon } from './glyphs.tsx'
import { usePresence } from './presence.ts'

type TriggerProps = {
  readonly 'aria-haspopup': 'menu'
  readonly 'aria-expanded': boolean
  readonly onClick: () => void
}

const CloseMenu = createContext<() => void>(() => {})

/**
 * A popover of 32px options anchored to its trigger. It closes on a choice, on Escape and on a click outside, and the
 * arrow keys move between options.
 */
export function Menu({
  trigger,
  label,
  side = 'below',
  align = 'start',
  className,
  children,
}: {
  readonly trigger: (props: TriggerProps) => ReactNode
  readonly label: string
  readonly side?: 'below' | 'above'
  readonly align?: 'start' | 'end'
  /** Added to the popover, for a menu laid out beyond a column of options. */
  readonly className?: string
  readonly children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const presence = usePresence(open)
  const anchor = useRef<HTMLSpanElement>(null)
  const list = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const items = options(list.current)
    ;(items.find((item) => item.getAttribute('aria-checked') === 'true') ?? items[0])?.focus()
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && anchor.current?.contains(event.target)) return
      setOpen(false)
    }
    document.addEventListener('pointerdown', onPointerDown)
    return () => document.removeEventListener('pointerdown', onPointerDown)
  }, [open])

  function onKeyDown(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key === 'Escape') {
      event.preventDefault()
      setOpen(false)
      anchor.current?.querySelector<HTMLElement>('[aria-haspopup]')?.focus()
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    const items = options(list.current)
    const at = document.activeElement instanceof HTMLElement ? items.indexOf(document.activeElement) : -1
    const next = event.key === 'ArrowDown' ? at + 1 : at - 1
    items[(next + items.length) % items.length]?.focus()
  }

  return (
    <span ref={anchor} className="pier-anchor">
      {trigger({ 'aria-haspopup': 'menu', 'aria-expanded': open, onClick: () => setOpen(!open) })}
      {presence.shown ? (
        <div
          ref={list}
          className={className === undefined ? 'pier-menu' : `pier-menu ${className}`}
          role="menu"
          aria-label={label}
          data-side={side}
          data-align={align}
          data-leaving={presence.leaving ? '' : undefined}
          onKeyDown={onKeyDown}
          onAnimationEnd={presence.onAnimationEnd}
        >
          <CloseMenu.Provider value={() => setOpen(false)}>{children}</CloseMenu.Provider>
        </div>
      ) : null}
    </span>
  )
}

/** An option. `checked` marks the current value with a check; leave it out for an action. */
export function MenuItem({
  children,
  onSelect,
  checked,
  lead,
  meta,
  onKeyDown,
}: {
  readonly children: ReactNode
  readonly onSelect: () => void
  readonly checked?: boolean
  readonly lead?: ReactNode
  readonly meta?: ReactNode
  /** Runs before the menu's own keys; stopping the event keeps them from moving the focus. */
  readonly onKeyDown?: (event: KeyboardEvent<HTMLButtonElement>) => void
}) {
  const close = useContext(CloseMenu)
  return (
    <button
      type="button"
      className="pier-menu-item"
      {...(checked === undefined ? { role: 'menuitem' } : { role: 'menuitemradio', 'aria-checked': checked })}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onClick={() => {
        close()
        onSelect()
      }}
    >
      {lead === undefined ? null : <span className="pier-mark">{lead}</span>}
      <span className="pier-menu-text">{children}</span>
      {meta === undefined ? null : <span className="pier-menu-meta">{meta}</span>}
      {checked === true ? <Icon name="check" size="sm" className="pier-check" /> : null}
    </button>
  )
}

export function MenuLabel({ children }: { readonly children: string }) {
  return <div className="pier-menu-label">{children}</div>
}

export function MenuSeparator() {
  return <hr className="pier-menu-sep" />
}

function options(list: HTMLElement | null): readonly HTMLElement[] {
  return list === null ? [] : [...list.querySelectorAll<HTMLElement>('[role="menuitem"],[role="menuitemradio"]')]
}
