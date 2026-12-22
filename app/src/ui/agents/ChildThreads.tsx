import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { ChildThread, ThreadStatus } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useState } from 'react'
import { applyChildPatch, elapsed, hasEnded, returnedLine } from '../../state/agents.ts'
import { clockAtom, inspectorOpenAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { inspectorTabAtom } from '../../state/preview.ts'
import { Chevron, StatusIcon } from '../glyphs.tsx'
import { AppLink, threadHref, useOpen } from '../links.tsx'
import { useChangedSinceMount, usePresentList } from '../presence.ts'
import { Markdown } from '../thread/Markdown.tsx'
import '../agents.css'

/**
 * The child threads a call started, as rows of one card: each says what it does, on which model, for how long, and
 * opens as an ordinary thread. Once all of them ended, a line under the card says what they returned.
 */
export function ChildThreads({ items, enter }: { readonly items: readonly ChildThread[]; readonly enter: boolean }) {
  const { entries, onLeft } = usePresentList(items, (child) => child.threadId)
  return (
    <>
      <ul
        className={enter ? 'pd-card pd-card-list pier-children pd-up' : 'pd-card pd-card-list pier-children'}
        aria-label="Child threads"
      >
        {entries.map((entry) => (
          <ChildRow
            key={entry.key}
            child={entry.item}
            motion={entry.leaving ? 'pd-shrink' : entry.entering ? 'pd-grow' : null}
            onAnimationEnd={() => {
              if (entry.leaving) onLeft(entry.key)
            }}
          />
        ))}
      </ul>
      <Returned items={items} />
    </>
  )
}

function ChildRow({
  child,
  motion,
  onAnimationEnd,
}: {
  readonly child: ChildThread
  readonly motion: string | null
  readonly onAnimationEnd: () => void
}) {
  const lineChanged = useChangedSinceMount(child.line)
  return (
    <li
      className={motion === null ? 'pd-row pd-row-child' : `pd-row pd-row-child ${motion}`}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) onAnimationEnd()
      }}
    >
      <ChildStatusIcon status={child.status} />
      <span className="pd-row-main">
        <span className="pier-child-name">{child.name}</span>
        <span
          key={child.line}
          className={lineChanged ? 'pd-small pd-muted pier-child-line pd-fade' : 'pd-small pd-muted pier-child-line'}
        >
          {child.line}
        </span>
      </span>
      {child.model === null ? null : <span className="pd-small pd-tertiary pier-child-model">{child.model}</span>}
      <Elapsed child={child} />
      {child.patch === 'ready' ? <PatchActions child={child} /> : <OpenChild child={child} />}
    </li>
  )
}

/** Stopped has no glyph of its own: it shows the empty circle of a thread that is not running, and says so. */
function ChildStatusIcon({ status }: { readonly status: ChildThread['status'] }) {
  const shown: ThreadStatus = status === 'stopped' ? 'queued' : status
  return (
    <span className="pier-child-status">
      <StatusIcon status={shown} labelled={status !== 'stopped'} draw className="pier-child-glyph" />
      {status === 'stopped' ? <span className="pd-sr">Stopped</span> : null}
    </span>
  )
}

function Elapsed({ child }: { readonly child: ChildThread }) {
  const counting = child.startedAt !== null && child.endedAt === null
  return counting ? (
    <LiveElapsed child={child} />
  ) : (
    <span className="pd-small pd-tertiary pier-child-elapsed">{elapsed(child, null)}</span>
  )
}

function LiveElapsed({ child }: { readonly child: ChildThread }) {
  const now = Option.getOrNull(AsyncResult.value(useAtomValue(clockAtom)))
  return <span className="pd-small pd-tertiary pier-child-elapsed">{elapsed(child, now)}</span>
}

function OpenChild({ child }: { readonly child: ChildThread }) {
  return (
    <AppLink className="pd-btn pd-btn-sm" href={threadHref(child.threadId)} label={`Open ${child.name}`}>
      Open
    </AppLink>
  )
}

/** A child that changed files in its own worktree offers them to the parent's checkout. */
function PatchActions({ child }: { readonly child: ChildThread }) {
  const apply = useCommand(applyChildPatch)
  const setTab = useAtomSet(inspectorTabAtom(child.threadId))
  const setInspectorOpen = useAtomSet(inspectorOpenAtom)
  const open = useOpen()
  const [applying, setApplying] = useState(false)
  return (
    <span className="pier-child-actions pd-up">
      <button
        type="button"
        className="pd-btn pd-btn-sm"
        onClick={() => {
          setTab('changes')
          setInspectorOpen(true)
          open({ href: threadHref(child.threadId) })
        }}
      >
        Review patch
      </button>
      <button
        type="button"
        className="pd-btn pd-btn-sm pd-btn-secondary"
        disabled={applying}
        onClick={() => {
          setApplying(true)
          void apply({ payload: { threadId: child.threadId } }).finally(() => setApplying(false))
        }}
      >
        Apply
      </button>
    </span>
  )
}

/** Folded, the line counts what the children returned; open, it shows each answer as its parent read it. */
function Returned({ items }: { readonly items: readonly ChildThread[] }) {
  const [open, setOpen] = useState(false)
  const line = returnedLine(items)
  if (line === null) return null
  return (
    <div className="pd-reasoning pier-returned pd-up">
      <button type="button" className="pd-work" aria-expanded={open} onClick={() => setOpen(!open)}>
        <StatusIcon status="done" labelled={false} draw className="pier-child-glyph" />
        <span className="pd-step-label">{line.label}</span>
        <Chevron className="pd-chevron" />
        {line.duration === null ? null : <span className="pd-step-meta">{line.duration}</span>}
      </button>
      <div className="pd-fold">
        <div>
          <ol className="pier-returned-list">
            {items.filter(hasEnded).map((child) => (
              <li key={child.threadId} className="pier-returned-item">
                <AppLink className="pier-returned-name" href={threadHref(child.threadId)}>
                  {child.name}
                </AppLink>
                {child.answer === '' ? (
                  <p className="pd-small pd-tertiary">{child.line}</p>
                ) : (
                  <Markdown text={child.answer} />
                )}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </div>
  )
}
