import type { Ask, AskAnswer, InboxAction, InboxItem, PermissionDecision } from '@pier/protocol'
import { useState } from 'react'
import { formatTime } from '../../state/format.ts'
import { ACTION_LABELS, type Answered, codeSpans, OUTCOME_LINES, type Outcome } from '../../state/inbox.ts'
import { Icon, Square, StatusIcon } from '../glyphs.tsx'
import { AppLink, threadHref, useOpen } from '../links.tsx'
import { Segmented } from '../Segmented.tsx'
import { Failure } from '../Shell.tsx'

type Permission = Extract<Ask, { readonly _tag: 'Permission' }>
type Question = Extract<Ask, { readonly _tag: 'Dialog' }>

/** The detail beside the Inbox list: an approval or a question to answer, or what happened and what to do next. */
export function Detail({
  item,
  answer,
  onAnswer,
  onAction,
}: {
  readonly item: InboxItem
  readonly answer: Answered | null
  readonly onAnswer: (reply: AskAnswer, outcome: Outcome) => void
  readonly onAction: (action: InboxAction) => void
}) {
  if (answer !== null) return <Resolved item={item} answer={answer} />
  switch (item.ask?._tag) {
    case 'Permission':
      return <Approval item={item} ask={item.ask} onAnswer={onAnswer} />
    case 'Dialog':
      return <QuestionDetail item={item} ask={item.ask} onAnswer={onAnswer} />
    case undefined:
      return <Summary item={item} onAction={onAction} />
  }
}

function Approval({
  item,
  ask,
  onAnswer,
}: {
  readonly item: InboxItem
  readonly ask: Permission
  readonly onAnswer: (reply: AskAnswer, outcome: Outcome) => void
}) {
  const [grant, setGrant] = useState<Exclude<PermissionDecision, 'denied'>>('once')
  return (
    <section className="pd-up" aria-label={ask.title}>
      <h2>{ask.title}</h2>
      <dl className="pd-kv nav-inbox-kv">
        <Asker item={item} />
        <dt>Grant</dt>
        <dd>
          <Segmented
            label="Grant"
            options={[
              { value: 'once', label: 'Once' },
              { value: 'thread', label: 'This thread' },
            ]}
            value={grant}
            onChange={setGrant}
          />
        </dd>
      </dl>
      <pre className="pd-code nav-inbox-code">{ask.subjects.join('\n')}</pre>
      <div className="nav-inbox-buttons">
        <button
          type="button"
          className="pd-btn pd-btn-secondary"
          onClick={() => onAnswer({ _tag: 'Permission', decision: 'denied' }, 'denied')}
        >
          Deny
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-primary"
          onClick={() => onAnswer({ _tag: 'Permission', decision: grant }, grant)}
        >
          {grant === 'once' ? 'Allow once' : 'Allow for this thread'}
        </button>
      </div>
      <Failure className="nav-inbox-error" />
    </section>
  )
}

/** A question an extension asked through pi's dialogs: pick an option, confirm, or type an answer. */
function QuestionDetail({
  item,
  ask,
  onAnswer,
}: {
  readonly item: InboxItem
  readonly ask: Question
  readonly onAnswer: (reply: AskAnswer, outcome: Outcome) => void
}) {
  const [value, setValue] = useState(ask.prefill ?? '')
  const submit = () => onAnswer({ _tag: 'Value', value }, 'answered')
  return (
    <section className="pd-up" aria-label={ask.title}>
      <h2>{ask.title}</h2>
      {ask.message === null ? null : <p className="nav-inbox-note">{ask.message}</p>}
      <dl className="pd-kv nav-inbox-kv">
        <Asker item={item} />
      </dl>
      {ask.kind === 'select' ? (
        <div className="nav-inbox-choices">
          {ask.options.map((option) => (
            <button
              key={option}
              type="button"
              className="pd-btn pd-btn-secondary"
              onClick={() => onAnswer({ _tag: 'Value', value: option }, 'answered')}
            >
              {option}
            </button>
          ))}
        </div>
      ) : null}
      {ask.kind === 'input' ? (
        <label className="pd-field nav-inbox-answer">
          <span className="pd-sr">{ask.title}</span>
          <input
            value={value}
            placeholder={ask.placeholder ?? undefined}
            onChange={(event) => setValue(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') submit()
            }}
          />
        </label>
      ) : null}
      {ask.kind === 'editor' ? (
        <textarea
          className="nav-inbox-editor"
          aria-label={ask.title}
          placeholder={ask.placeholder ?? undefined}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      ) : null}
      <div className="nav-inbox-buttons">
        <button
          type="button"
          className="pd-btn pd-btn-secondary"
          onClick={() => onAnswer({ _tag: 'Cancelled' }, 'cancelled')}
        >
          Cancel
        </button>
        {ask.kind === 'confirm' ? (
          <button
            type="button"
            className="pd-btn pd-btn-primary"
            onClick={() => onAnswer({ _tag: 'Confirmed', confirmed: true }, 'answered')}
          >
            Confirm
          </button>
        ) : null}
        {ask.kind === 'input' || ask.kind === 'editor' ? (
          <button type="button" className="pd-btn pd-btn-primary" onClick={submit}>
            Submit
          </button>
        ) : null}
      </div>
      <Failure className="nav-inbox-error" />
    </section>
  )
}

/** A run that finished, failed or was missed, or a thread back from snooze: what happened, and what to do next. */
function Summary({ item, onAction }: { readonly item: InboxItem; readonly onAction: (action: InboxAction) => void }) {
  const thread = item.thread
  const open = useOpen()
  return (
    <section className="pd-up" aria-label={item.title}>
      <h2>{item.title}</h2>
      {item.woke ? (
        <p className="nav-inbox-note">Woke from snooze</p>
      ) : item.detail === null ? null : (
        <p className="nav-inbox-note">
          {codeSpans(item.detail).map((part, index) =>
            part.code ? (
              <span key={index} className="pd-mono">
                {part.text}
              </span>
            ) : (
              part.text
            ),
          )}
        </p>
      )}
      <dl className="pd-kv nav-inbox-kv">
        {thread === null ? null : (
          <>
            <dt>Thread</dt>
            <dd>
              <ThreadName thread={thread} />
            </dd>
          </>
        )}
        {item.project === null ? null : (
          <>
            <dt>Project</dt>
            <dd>
              <Square color={item.project.color} />
              {item.project.name}
            </dd>
          </>
        )}
        <dt>When</dt>
        <dd className="pd-num">{formatWhen(item.at)}</dd>
      </dl>
      <div className="nav-inbox-buttons">
        {thread === null ? null : (
          <button
            type="button"
            className={item.action === null ? 'pd-btn pd-btn-primary' : 'pd-btn pd-btn-secondary'}
            onClick={() => open({ href: threadHref(thread.id) })}
          >
            Open thread
          </button>
        )}
        {item.action === null ? null : <ActionButton action={item.action} onAction={onAction} />}
      </div>
      <Failure className="nav-inbox-error" />
    </section>
  )
}

function ActionButton({
  action,
  onAction,
}: {
  readonly action: InboxAction
  readonly onAction: (action: InboxAction) => void
}) {
  return (
    <button type="button" className="pd-btn pd-btn-primary" onClick={() => onAction(action)}>
      {ACTION_LABELS[action]}
    </button>
  )
}

/** An ask answered here: how, and when. */
function Resolved({ item, answer }: { readonly item: InboxItem; readonly answer: Answered }) {
  const allowed = answer.outcome !== 'denied' && answer.outcome !== 'cancelled'
  return (
    <section className="pd-up nav-inbox-resolved" aria-label={item.title}>
      <h2>{item.title}</h2>
      <div role="status" className="nav-inbox-status">
        {allowed ? <StatusIcon status="done" labelled={false} draw /> : <Icon name="close" size="xs" />}
        <span>
          {OUTCOME_LINES[answer.outcome]} · <span className="pd-num">{formatTime(answer.at)}</span>
        </span>
      </div>
    </section>
  )
}

/** Who asked, and in which project: the rows an ask's detail starts with. */
function Asker({ item }: { readonly item: InboxItem }) {
  return (
    <>
      {item.thread === null ? null : (
        <>
          <dt>Requested by</dt>
          <dd>
            <ThreadName thread={item.thread} />
          </dd>
        </>
      )}
      {item.project === null ? null : (
        <>
          <dt>Target</dt>
          <dd>
            <Square color={item.project.color} />
            {item.project.name}
          </dd>
        </>
      )}
    </>
  )
}

function ThreadName({ thread }: { readonly thread: NonNullable<InboxItem['thread']> }) {
  return (
    <>
      <AppLink className="nav-inbox-link" href={threadHref(thread.id)}>
        {thread.title}
      </AppLink>
      {thread.branch === null ? null : (
        <>
          {' '}
          <span className="pd-tertiary">›</span> <span className="pd-mono">{thread.branch}</span>
        </>
      )}
    </>
  )
}

/** When an item happened: `14:02` today, `Dec 8, 14:02` before. */
function formatWhen(at: number): string {
  const date = new Date(at)
  return date.toDateString() === new Date().toDateString()
    ? formatTime(at)
    : `${date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}, ${formatTime(at)}`
}
