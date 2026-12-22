import { useAtomValue } from '@effect/atom-react'
import type { ShelfItem, ThreadShelf } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { nowAtom, shelfAtom, sidebarOpenAtom } from '../state/atoms.ts'
import { formatAge, formatUpcoming } from '../state/format.ts'
import { Square } from './glyphs.tsx'
import { AppLink, threadHref } from './links.tsx'
import { Present } from './Present.tsx'
import { useChangedSinceMount } from './presence.ts'
import { ShowSidebar } from './Shell.tsx'

const SHELVES = {
  snoozed: { title: 'Snoozed', empty: 'Nothing snoozed' },
  settled: { title: 'Settled', empty: 'Nothing settled' },
} as const satisfies Record<ThreadShelf, { readonly title: string; readonly empty: string }>

/** The threads set aside: snoozed until a time, or settled. */
export function ShelfPage({ shelf }: { readonly shelf: ThreadShelf }) {
  const sidebarOpen = useAtomValue(sidebarOpenAtom)
  const items = Option.getOrNull(AsyncResult.value(useAtomValue(shelfAtom(shelf))))
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(nowAtom)))
  const { title, empty } = SHELVES[shelf]
  return (
    <main className="pd-panel">
      <header
        className={sidebarOpen ? 'pd-header pd-header-list' : 'pd-header pd-header-list pier-collapsed-head'}
        data-pier-drag=""
      >
        {sidebarOpen ? null : <ShowSidebar />}
        <h1 className="pd-header-title">{title}</h1>
        <HeaderCount value={items?.length ?? 0} />
      </header>
      <div className="pier-list-body">
        {items === null ? null : items.length === 0 ? (
          <p className="pier-list-empty pd-up">{empty}</p>
        ) : (
          <div className="pd-card pd-card-list">
            <Present items={items} keyOf={(item) => item.thread.id}>
              {(item) => <ShelfRow item={item} shelf={shelf} now={now} />}
            </Present>
          </div>
        )}
      </div>
    </main>
  )
}

function HeaderCount({ value }: { readonly value: number }) {
  const changed = useChangedSinceMount(value)
  return value === 0 ? null : (
    <span key={value} className={changed ? 'pd-header-count pd-pop' : 'pd-header-count'}>
      {value}
    </span>
  )
}

function ShelfRow({
  item,
  shelf,
  now,
}: {
  readonly item: ShelfItem
  readonly shelf: ThreadShelf
  readonly now: number | null
}) {
  const when = now === null ? '' : shelf === 'snoozed' ? formatUpcoming(item.at, now) : formatAge(item.at, now)
  return (
    <AppLink className="pd-row pd-row-child" href={threadHref(item.thread.id)}>
      <span className="pd-nav-mark">
        <Square color={item.color} />
      </span>
      <span className="pd-row-main">
        <span className="pd-nav-text">{item.thread.title}</span>
        <span className="pd-small pd-muted">{item.projectName}</span>
      </span>
      <span className="pd-small pd-tertiary">{when}</span>
    </AppLink>
  )
}
