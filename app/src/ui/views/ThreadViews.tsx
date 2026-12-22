import { RegistryContext, useAtomSet } from '@effect/atom-react'
import type { Ask, AskAnswer, PermissionDecision, ProjectColor, ThreadId, View } from '@pier/protocol'
import { useContext, useEffect, useRef, useState } from 'react'
import { appCommand, appHref, useAppCommand } from '../../state/apps.ts'
import { failureAtom, inspectorOpenAtom } from '../../state/atoms.ts'
import { inspectorTabAtom } from '../../state/preview.ts'
import { previewViewAtom, type ThreadView } from '../../state/views.ts'
import { StatusIcon } from '../glyphs.tsx'
import { useOpen } from '../links.tsx'
import { Present } from '../Present.tsx'
import { Segmented } from '../Segmented.tsx'
import { ViewCards, ViewFigure } from './blocks.tsx'

/** The thread a view belongs to, for its actions. */
export type ViewSource = {
  readonly threadId: ThreadId
  readonly title: string
  readonly color: ProjectColor
}

/** A view where pi showed it in the thread: cards, or a figure when it has a title. */
export function ViewPart({
  source,
  viewKey,
  view,
  enter,
}: {
  readonly source: ViewSource
  readonly viewKey: string
  readonly view: View
  readonly enter: boolean
}) {
  if (view.title === undefined) return <ViewCards view={view} enter={enter} />
  return (
    <ViewFigure
      view={view}
      enter={enter}
      actions={
        <>
          <OpenInPreview threadId={source.threadId} viewKey={viewKey} />
          <SaveAsApp source={source} viewKey={viewKey} view={view} className="pd-btn pd-btn-sm" />
        </>
      }
    />
  )
}

function OpenInPreview({ threadId, viewKey }: { readonly threadId: ThreadId; readonly viewKey: string }) {
  const open = useOpenPreview()
  return (
    <button type="button" className="pd-btn pd-btn-sm" onClick={() => open(threadId, viewKey)}>
      Open in Preview
    </button>
  )
}

/** Opens the inspector on a thread's Preview tab, showing the view named, or what the tab showed last. */
export function useOpenPreview(): (threadId: ThreadId, viewKey: string | null) => void {
  const registry = useContext(RegistryContext)
  return (threadId, viewKey) => {
    if (viewKey !== null) registry.set(previewViewAtom(threadId), viewKey)
    registry.set(inspectorTabAtom(threadId), 'preview')
    registry.set(inspectorOpenAtom, true)
  }
}

/** Save as app: makes an app of the view, then shows it on the Apps page. */
export function SaveAsApp({
  source,
  viewKey,
  view,
  className,
}: {
  readonly source: ViewSource
  readonly viewKey: string
  readonly view: View
  readonly className: string
}) {
  const save = useAppCommand(appCommand.save)
  const open = useOpen()
  const setFailure = useAtomSet(failureAtom)
  useEffect(() => {
    if (save.failure !== null) setFailure(save.failure)
  }, [save.failure, setFailure])
  async function onSave() {
    const id = await save.run({
      payload: {
        threadId: source.threadId,
        threadTitle: source.title,
        color: source.color,
        viewId: viewKey,
        view,
      },
    })
    if (id !== null) open({ href: appHref(id) })
  }
  return (
    <button type="button" className={className} disabled={save.busy} onClick={() => void onSave()}>
      Save as app
    </button>
  )
}

/** When pi shows a view meant for Preview while the thread is open, the inspector opens on it. */
export function usePreviewArrivals(threadId: ThreadId, views: readonly ThreadView[]) {
  const open = useOpenPreview()
  const seen = useRef<ReadonlySet<string> | null>(null)
  const keys = views.filter((view) => view.view.where === 'preview').map((view) => view.key)
  useEffect(() => {
    if (seen.current === null) {
      seen.current = new Set(keys)
      return
    }
    const known = seen.current
    const arrived = keys.find((key) => !known.has(key))
    seen.current = new Set([...known, ...keys])
    if (arrived !== undefined) open(threadId, arrived)
  })
}

/** The line a question leaves once answered: a check and what the user chose. */
export function AnsweredLine({ text, enter }: { readonly text: string; readonly enter: boolean }) {
  return (
    <div className={enter ? 'pier-answered pd-up' : 'pier-answered'} role="status">
      <StatusIcon status="done" className="pier-view-ic" draw={enter} labelled={false} />
      <span>{text}</span>
    </div>
  )
}

/** The questions and approvals pi waits on, each a card in the thread; a card leaves once answered. */
export function AskCards({
  asks,
  onAnswer,
}: {
  readonly asks: readonly Ask[]
  readonly onAnswer: (askId: string, answer: AskAnswer) => void
}) {
  return (
    <Present items={asks} keyOf={(ask) => ask.id} enter="pd-up" leave="pd-leave">
      {(ask) =>
        ask._tag === 'Permission' ? (
          <PermissionCard ask={ask} onAnswer={(answer) => onAnswer(ask.id, answer)} />
        ) : (
          <QuestionCard ask={ask} onAnswer={(answer) => onAnswer(ask.id, answer)} />
        )
      }
    </Present>
  )
}

function NeedsYou() {
  return <span className="pd-badge pd-badge-needs">Needs you</span>
}

function PermissionCard({
  ask,
  onAnswer,
}: {
  readonly ask: Extract<Ask, { readonly _tag: 'Permission' }>
  readonly onAnswer: (answer: AskAnswer) => void
}) {
  const [grant, setGrant] = useState<Exclude<PermissionDecision, 'denied'>>('once')
  const titleId = `ask-${ask.id}`
  return (
    <section className="pd-card pier-ask-card" data-kind="permission" aria-labelledby={titleId}>
      <div className="pier-ask-heading">
        <div className="pd-ask-head">
          <NeedsYou />
          {ask.batch ? <span className="pd-tertiary">One codemode batch</span> : null}
        </div>
        <span id={titleId} className="pier-ask-title">
          {ask.title}
        </span>
      </div>
      <div className="pier-ask-lines">
        {ask.subjects.map((subject, index) => (
          <div key={`${index}:${subject}`}>
            <span className="pd-tertiary">{index + 1}</span>
            <span>{subject}</span>
          </div>
        ))}
      </div>
      <div className="pier-ask-foot">
        <Segmented
          label="Grant"
          options={[
            { value: 'once', label: 'Once' },
            { value: 'thread', label: 'This thread' },
          ]}
          value={grant}
          onChange={setGrant}
        />
        <span className="pd-spacer" />
        <button
          type="button"
          className="pd-btn pd-btn-secondary"
          onClick={() => onAnswer({ _tag: 'Permission', decision: 'denied' })}
        >
          Deny
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-primary"
          onClick={() => onAnswer({ _tag: 'Permission', decision: grant })}
        >
          {grant === 'once' ? 'Allow once' : 'Allow for this thread'}
        </button>
      </div>
    </section>
  )
}

/** A question pi or an extension asked: pick an option, confirm, or type the answer; Skip leaves it unanswered. */
function QuestionCard({
  ask,
  onAnswer,
}: {
  readonly ask: Extract<Ask, { readonly _tag: 'Dialog' }>
  readonly onAnswer: (answer: AskAnswer) => void
}) {
  const [chosen, setChosen] = useState<string | null>(null)
  const [value, setValue] = useState(ask.prefill ?? '')
  const titleId = `ask-${ask.id}`
  const skip = (
    <button type="button" className="pd-btn" onClick={() => onAnswer({ _tag: 'Cancelled' })}>
      Skip
    </button>
  )
  function choose(option: string) {
    setChosen(option)
    onAnswer({ _tag: 'Value', value: option })
  }
  return (
    <section className="pd-card pier-ask-card" data-kind="question" aria-labelledby={titleId}>
      <div className="pd-ask-head">
        <NeedsYou />
        <span id={titleId} className="pier-ask-title">
          {ask.title}
        </span>
      </div>
      {ask.message === null ? null : <p className="pier-ask-text">{ask.message}</p>}
      {ask.kind === 'select' ? (
        <div className="pier-ask-choices" role="radiogroup" aria-labelledby={titleId}>
          {ask.options.map((option) => (
            // biome-ignore lint/a11y/useSemanticElements: the choices are buttons styled as the DS draws them
            <button
              key={option}
              type="button"
              role="radio"
              aria-checked={chosen === option}
              className="pd-btn pd-btn-secondary pd-num"
              disabled={chosen !== null}
              onClick={() => choose(option)}
            >
              {option}
            </button>
          ))}
          {skip}
        </div>
      ) : null}
      {ask.kind === 'input' ? (
        <label className="pd-field">
          <span className="pd-sr">{ask.title}</span>
          <input
            value={value}
            placeholder={ask.placeholder ?? undefined}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && value !== '') onAnswer({ _tag: 'Value', value })
            }}
          />
        </label>
      ) : null}
      {ask.kind === 'editor' ? (
        <textarea
          className="pier-ask-editor"
          aria-label={ask.title}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      ) : null}
      {ask.kind === 'select' ? null : (
        <div className="pier-ask-foot">
          <span className="pd-spacer" />
          {ask.kind === 'confirm' ? (
            <>
              <button
                type="button"
                className="pd-btn pd-btn-secondary"
                onClick={() => onAnswer({ _tag: 'Confirmed', confirmed: false })}
              >
                Cancel
              </button>
              <button
                type="button"
                className="pd-btn pd-btn-primary"
                onClick={() => onAnswer({ _tag: 'Confirmed', confirmed: true })}
              >
                Confirm
              </button>
            </>
          ) : (
            <>
              {skip}
              <button
                type="button"
                className="pd-btn pd-btn-primary"
                disabled={value === ''}
                onClick={() => onAnswer({ _tag: 'Value', value })}
              >
                Submit
              </button>
            </>
          )}
        </div>
      )}
    </section>
  )
}
