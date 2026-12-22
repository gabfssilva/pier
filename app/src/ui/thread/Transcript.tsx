import { useAtomValue } from '@effect/atom-react'
import type { Ask, AskAnswer, ChildThread, ThreadMeta, Turn } from '@pier/protocol'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { aroundChildren, childrenAtom, childrenByTurn } from '../../state/agents.ts'
import { hostUrl } from '../../state/connection.ts'
import type { TurnFailure } from '../../state/failures.ts'
import { mcpCalls, type Part, type ThreadView, threadViews, turnParts } from '../../state/views.ts'
import { ChildOf } from '../agents/ChildOf.tsx'
import { ChildThreads } from '../agents/ChildThreads.tsx'
import { McpAppFrames } from '../views/McpAppFrame.tsx'
import { AnsweredLine, AskCards, usePreviewArrivals, ViewPart, type ViewSource } from '../views/ThreadViews.tsx'
import { Markdown } from './Markdown.tsx'
import { ModelLoadLine, ResumedLine, TrustCard, TurnFailureView, WidgetNotes } from './Notices.tsx'
import { Reasoning } from './WorkLine.tsx'

/**
 * The 720px reading column: the user's messages as bubbles, pi's work as trails, its replies as plain text, the views
 * pi shows as cards, and the questions and approvals it waits on as cards to answer.
 */
export function Transcript({
  turns,
  meta,
  failure,
  onAnswer,
  onRestore,
}: {
  readonly turns: readonly Turn[]
  readonly meta: ThreadMeta
  /** Why the latest turn stopped, when it failed or pi exited. */
  readonly failure: TurnFailure | null
  readonly onAnswer: (askId: string, answer: AskAnswer) => void
  readonly onRestore: (checkpointId: string) => void
}) {
  const asks = meta.asks
  // Steps already there when the thread opened don't rise in; the ones that arrive while it is open do.
  const seen = useRef<ReadonlySet<string> | null>(null)
  if (seen.current === null) {
    seen.current = new Set(turns.flatMap((turn) => [turn.id, ...turn.steps.map((step) => step.id)]))
  }
  const initial = seen.current
  const isNew = (id: string) => !initial.has(id)
  const last = turns.at(-1)
  const children = childrenByTurn(
    turns,
    AsyncResult.getOrElse(useAtomValue(childrenAtom(meta.id)), () => []),
  )
  const views = threadViews(turns)
  usePreviewArrivals(meta.id, views)
  const source: ViewSource = { threadId: meta.id, title: meta.title, color: meta.color }

  return (
    <section className="pd-transcript" aria-label="Transcript">
      <ChildOf meta={meta} />
      {turns.map((turn) => (
        <TurnView
          key={turn.id}
          turn={turn}
          childThreads={children.get(turn.id) ?? []}
          asks={turn === last ? asks : []}
          views={views}
          source={source}
          number={turns.indexOf(turn) + 1}
          outcome={turn === last && failure !== null ? <TurnFailureView threadId={meta.id} failure={failure} /> : null}
          isNew={isNew}
          onAnswer={onAnswer}
          onRestore={onRestore}
        />
      ))}
      {last === undefined && asks.length > 0 ? (
        <div className="pd-turn">
          <AskCards asks={asks} onAnswer={onAnswer} />
        </div>
      ) : null}
      <ModelLoadLine load={meta.loading} />
      <WidgetNotes threadId={meta.id} widgets={meta.widgets} />
      <TrustCard meta={meta} />
    </section>
  )
}

function TurnView({
  turn,
  childThreads,
  asks,
  views,
  source,
  number,
  outcome,
  isNew,
  onAnswer,
  onRestore,
}: {
  readonly turn: Turn
  /** The child threads the turn started, whose card follows the call that started them. */
  readonly childThreads: readonly ChildThread[]
  readonly asks: readonly Ask[]
  readonly views: readonly ThreadView[]
  readonly source: ViewSource
  readonly number: number
  /** What the latest turn shows when it failed, in place of its plain outcome. */
  readonly outcome: ReactNode
  readonly isNew: (id: string) => boolean
  readonly onAnswer: (askId: string, answer: AskAnswer) => void
  readonly onRestore: (checkpointId: string) => void
}) {
  const working = turn.status === 'working'
  const around = aroundChildren(turn.steps, childThreads)
  const before = turnParts(around.before, views)
  const after = turnParts(around.after, views)
  const tail = [...before, ...after].at(-1)
  const images = turn.attachments.filter((attachment) => attachment.url !== null)
  const resumed = useResumed(turn)

  return (
    <div className={isNew(turn.id) ? 'pd-turn pd-up' : 'pd-turn'}>
      {turn.steered ? (
        <div className="pd-steered">
          <span className="pd-small pd-tertiary">Steered</span>
          <div className="pd-bubble">{turn.prompt}</div>
        </div>
      ) : (
        <div className="pd-user">
          {images.length === 0 ? null : (
            <div className="pier-thumbs">
              {images.map((image) =>
                image.url === null ? null : (
                  <img key={image.url} className="pd-thumb" src={hostUrl(image.url)} alt={image.name} />
                ),
              )}
            </div>
          )}
          <div className="pd-bubble">{turn.prompt}</div>
        </div>
      )}
      {before.map((part) => (
        <PartView
          key={part.id}
          part={part}
          source={source}
          live={working && part === tail}
          working={working}
          isNew={isNew}
          onRestore={onRestore}
        />
      ))}
      {childThreads.length === 0 ? null : (
        <ChildThreads items={childThreads} enter={isNew(childThreads[0]?.call ?? turn.id)} />
      )}
      {after.map((part) => (
        <PartView
          key={part.id}
          part={part}
          source={source}
          live={working && part === tail}
          working={working}
          isNew={isNew}
          onRestore={onRestore}
        />
      ))}
      {turn.answer.length === 0 ? null : <Markdown text={turn.answer} />}
      <AskCards asks={asks} onAnswer={onAnswer} />
      {outcome ?? <Outcome turn={turn} />}
      {resumed.shown ? <ResumedLine turn={number} onGone={resumed.hide} /> : null}
    </div>
  )
}

/** A turn that pi ran again after it exited says so for a moment. */
function useResumed(turn: Turn): { readonly shown: boolean; readonly hide: () => void } {
  const previous = useRef(turn.status)
  const [shown, setShown] = useState(false)
  useEffect(() => {
    if (previous.current === 'exited' && turn.status === 'working') setShown(true)
    previous.current = turn.status
  }, [turn.status])
  return { shown, hide: () => setShown(false) }
}

function PartView({
  part,
  source,
  live,
  working,
  isNew,
  onRestore,
}: {
  readonly part: Part
  readonly source: ViewSource
  readonly live: boolean
  readonly working: boolean
  readonly isNew: (id: string) => boolean
  readonly onRestore: (checkpointId: string) => void
}) {
  switch (part._tag) {
    case 'Prose':
      return <Markdown text={part.text} />
    case 'Work':
      return (
        <>
          <Reasoning steps={part.steps} live={live} turnWorking={working} isNew={isNew} onRestore={onRestore} />
          <McpAppFrames threadId={source.threadId} calls={mcpCalls(part)} working={working} />
        </>
      )
    case 'View':
      return <ViewPart source={source} viewKey={part.key} view={part.view} enter={isNew(part.id)} />
    case 'Answered':
      return <AnsweredLine text={part.text} enter={isNew(part.id)} />
  }
}

function Outcome({ turn }: { readonly turn: Turn }) {
  switch (turn.status) {
    case 'working':
    case 'done':
      return null
    case 'aborted':
      return <span className="pd-small pd-tertiary">Stopped</span>
    case 'failed':
      return <p className="pier-outcome-failed">{turn.error ?? 'The run failed.'}</p>
    case 'exited':
      return <span className="pd-small pd-tertiary">pi exited during this turn</span>
  }
}
