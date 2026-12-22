import { useAtom, useAtomSet, useAtomValue } from '@effect/atom-react'
import type { ChangedFile, Changes, FileDiff, History, HistoryNode, ThreadId } from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type AnimationEvent, useEffect, useRef, useState } from 'react'
import { costNote } from '../../state/agents.ts'
import { changesAtom, command, diffAtom, historyAtom, inspectorOpenAtom } from '../../state/atoms.ts'
import { useCommand } from '../../state/commands.ts'
import { formatCost, formatTime, formatTokens } from '../../state/format.ts'
import { type InspectorTab, inspectorTabAtom } from '../../state/preview.ts'
import { plural } from '../../state/timeline.ts'
import { crossfade, useArrival } from '../arrival.ts'
import { Icon, StatusIcon } from '../glyphs.tsx'
import { AppLink, threadHref } from '../links.tsx'
import { usePresence } from '../presence.ts'
import { PreviewPicker, PreviewTab } from '../preview/PreviewTab.tsx'

/**
 * The panel beside a thread: the files it changed with their diff, its history, and the preview of its browsers and
 * devices, for which it widens. ⌘J folds it away.
 */
export function Inspector({
  threadId,
  motion,
  onAnimationEnd,
}: {
  readonly threadId: ThreadId
  /** `enter` grows it in, `leave` folds it away before it unmounts. */
  readonly motion: 'enter' | 'leave' | 'still'
  readonly onAnimationEnd: (event: AnimationEvent<Element>) => void
}) {
  const [tab, setTab] = useAtom(inspectorTabAtom(threadId))
  const setOpen = useAtomSet(inspectorOpenAtom)
  const changes = Option.getOrNull(AsyncResult.value(useAtomValue(changesAtom(threadId))))
  const panel = useRef<HTMLElement>(null)
  useArrival(panel, tab)

  // Preview widens the panel, and the thread reflows beside it: that movement is the switch's motion, and dissolving
  // the reflowing thread on top of it would show its text twice.
  function show(next: InspectorTab) {
    if (next === tab) return
    if (next === 'preview' || tab === 'preview') setTab(next)
    else crossfade(() => setTab(next))
  }

  return (
    <aside
      ref={panel}
      className="pd-panel pd-panel-inspector"
      aria-label="Inspector"
      data-motion={motion}
      data-tab={tab}
      onAnimationEnd={onAnimationEnd}
    >
      <div className="pd-inspector-tabs" role="tablist" aria-label="Inspector" data-pier-drag="">
        <button
          type="button"
          className="pd-tab"
          role="tab"
          aria-selected={tab === 'changes'}
          onClick={() => show('changes')}
        >
          Changes
          {changes === null || changes.files.length === 0 ? null : (
            <span className="pd-tab-count">{changes.files.length}</span>
          )}
        </button>
        <button
          type="button"
          className="pd-tab"
          role="tab"
          aria-selected={tab === 'history'}
          onClick={() => show('history')}
        >
          History
        </button>
        <button
          type="button"
          className="pd-tab"
          role="tab"
          aria-selected={tab === 'preview'}
          onClick={() => show('preview')}
        >
          Preview
        </button>
        <span className="pd-spacer" />
        {tab === 'preview' ? <PreviewPicker threadId={threadId} /> : null}
        <button
          type="button"
          className="pd-btn pd-btn-icon"
          aria-label="Collapse inspector"
          aria-keyshortcuts="Meta+J"
          onClick={() => setOpen(false)}
        >
          <Icon name="inspector-collapse" />
        </button>
      </div>
      {tab === 'changes' ? (
        <ChangesTab threadId={threadId} changes={changes} />
      ) : tab === 'history' ? (
        <HistoryTab threadId={threadId} />
      ) : (
        <PreviewTab threadId={threadId} />
      )}
    </aside>
  )
}

function ChangesTab({ threadId, changes }: { readonly threadId: ThreadId; readonly changes: Changes | null }) {
  const [selected, setSelected] = useState<string | null>(null)
  const [committing, setCommitting] = useState(false)
  const dialog = usePresence(committing)
  const openPr = useCommand(command.openPr)
  const files = changes?.files ?? []
  const current = files.find((file) => file.path === selected) ?? files[0] ?? null

  async function onOpenPr() {
    const url = await openPr({ payload: { threadId } })
    if (Option.isSome(url)) window.open(url.value, '_blank', 'noreferrer')
  }

  return (
    <>
      <div className="pd-inspector-body" role="tabpanel" aria-label="Changes">
        {files.length === 0 ? (
          <p className="pier-list-empty">{changes === null ? '' : 'No changes'}</p>
        ) : (
          <>
            <div className="pd-card pd-files">
              {files.map((file) => (
                <button
                  key={file.path}
                  type="button"
                  className="pd-file pd-up"
                  aria-current={file.path === current?.path}
                  onClick={() => setSelected(file.path)}
                >
                  <span className="pd-file-path">{file.path}</span>
                  <span className="pd-add">+{file.added}</span>
                  <span className="pd-del">−{file.removed}</span>
                </button>
              ))}
            </div>
            {current === null ? null : <DiffCard key={current.path} threadId={threadId} file={current} />}
          </>
        )}
      </div>
      <div className="pd-inspector-foot">
        {dialog.shown ? (
          <CommitDialog
            threadId={threadId}
            leaving={dialog.leaving}
            onClose={() => setCommitting(false)}
            onAnimationEnd={dialog.onAnimationEnd}
          />
        ) : null}
        <button
          type="button"
          className="pd-btn pd-btn-secondary"
          disabled={files.length === 0 || changes?.canOpenPr !== true}
          title={changes?.canOpenPr === false ? 'Needs gh and a GitHub remote' : undefined}
          onClick={() => void onOpenPr()}
        >
          Open PR
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-primary"
          disabled={files.length === 0}
          aria-expanded={committing}
          onClick={() => setCommitting(!committing)}
        >
          Commit…
        </button>
      </div>
    </>
  )
}

function DiffCard({ threadId, file }: { readonly threadId: ThreadId; readonly file: ChangedFile }) {
  const diff = Option.getOrNull(AsyncResult.value(useAtomValue(diffAtom({ threadId, path: file.path }))))
  const revert = useCommand(command.revertFile)
  const stage = useCommand(command.stageFile)
  return (
    <div className="pd-card pier-diff-card">
      <div className="pd-diff-head">
        <span className="pd-file-path">{file.path}</span>
        <button
          type="button"
          className="pd-btn pd-btn-sm"
          onClick={() => void revert({ payload: { threadId, path: file.path } })}
        >
          Revert
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-sm"
          aria-pressed={file.staged}
          onClick={() => void stage({ payload: { threadId, path: file.path, staged: !file.staged } })}
        >
          {file.staged ? 'Unstage' : 'Stage'}
        </button>
      </div>
      {diff === null ? null : <DiffBody diff={diff} />}
    </div>
  )
}

function DiffBody({ diff }: { readonly diff: FileDiff }) {
  if (diff.binary) return <div className="pd-diff pd-diff-hunk">Binary file</div>
  return (
    <div className="pd-diff">
      {diff.hunks.map((hunk, index) => (
        <div key={`${index}-${hunk.header}`}>
          <div className="pd-diff-hunk">{hunk.header}</div>
          {hunk.lines.map((line, at) => (
            <div
              key={`${at}-${line.number}`}
              className="pd-diff-line"
              data-kind={line.kind === 'context' ? undefined : line.kind}
            >
              <span className="pd-diff-num">{line.number}</span>
              <span className="pd-diff-sign">{line.kind === 'add' ? '+' : line.kind === 'del' ? '−' : ''}</span>
              <span className="pd-diff-code">{line.text}</span>
            </div>
          ))}
        </div>
      ))}
    </div>
  )
}

/** Commit… asks for the message in a small dialog over the foot, then commits what is staged, or everything. */
function CommitDialog({
  threadId,
  leaving,
  onClose,
  onAnimationEnd,
}: {
  readonly threadId: ThreadId
  readonly leaving: boolean
  readonly onClose: () => void
  readonly onAnimationEnd: (event: AnimationEvent<Element>) => void
}) {
  const [message, setMessage] = useState('')
  const commit = useCommand(command.commit)
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => input.current?.focus(), [])

  async function onCommit() {
    if (message.trim() === '') return
    const sha = await commit({ payload: { threadId, message: message.trim() } })
    if (Option.isSome(sha)) onClose()
  }

  return (
    <div
      className="pier-dialog"
      role="dialog"
      aria-label="Commit"
      data-leaving={leaving ? '' : undefined}
      onAnimationEnd={onAnimationEnd}
    >
      <label className="pd-sr" htmlFor="pier-commit-message">
        Commit message
      </label>
      <textarea
        id="pier-commit-message"
        placeholder="Commit message"
        ref={input}
        value={message}
        onChange={(event) => setMessage(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
          if (event.key === 'Enter' && event.metaKey) void onCommit()
        }}
      />
      <div className="pier-dialog-foot">
        <button type="button" className="pd-btn pd-btn-secondary" onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="pd-btn pd-btn-primary"
          disabled={message.trim() === ''}
          onClick={() => void onCommit()}
        >
          Commit
        </button>
      </div>
    </div>
  )
}

function HistoryTab({ threadId }: { readonly threadId: ThreadId }) {
  const history = Option.getOrNull(AsyncResult.value(useAtomValue(historyAtom(threadId))))
  const restore = useCommand(command.restoreCheckpoint)
  if (history === null) return <div className="pd-history" role="tabpanel" aria-label="History" />
  return (
    <div className="pd-history" role="tabpanel" aria-label="History">
      <Usage history={history} />
      <ol className="pd-rail" aria-label="Session tree">
        {history.nodes.map((node) => (
          <RailItem
            key={node.id}
            node={node}
            onRestore={(checkpointId) => void restore({ payload: { threadId, checkpointId } })}
          />
        ))}
      </ol>
    </div>
  )
}

function Usage({ history }: { readonly history: History }) {
  const { usage } = history
  const note = costNote(history.paidModels, history.localModels)
  return (
    <div className="pd-usage">
      <dl className="pd-kv">
        <dt>Tokens</dt>
        <dd>
          {formatTokens(usage.input)} in · {formatTokens(usage.output)} out
        </dd>
        <dt>Cost</dt>
        <dd>
          {formatCost(usage.cost)} {note === null ? null : <span className="pd-tertiary">{note}</span>}
        </dd>
      </dl>
      {history.childThreads === 0 ? null : (
        <p className="pd-usage-note">Includes {plural(history.childThreads, 'child thread')}</p>
      )}
    </div>
  )
}

function RailItem({ node, onRestore }: { readonly node: HistoryNode; readonly onRestore: (id: string) => void }) {
  switch (node._tag) {
    case 'Prompt':
      return (
        <li className="pd-rail-item">
          <span className="pd-node pd-node-dot" aria-hidden="true" />
          <span className="pd-rail-text">{node.text}</span>
          <span className="pd-rail-time">{formatTime(node.at)}</span>
        </li>
      )
    case 'Checkpoint':
      return (
        <li className="pd-rail-item pd-muted">
          <span className="pd-node">
            <Icon name="checkpoint" />
          </span>
          <span className="pd-rail-text">Checkpoint · {plural(node.files, 'file')}</span>
          <button type="button" className="pd-btn pd-btn-sm" onClick={() => onRestore(node.id)}>
            Restore
          </button>
        </li>
      )
    case 'Fork':
      return (
        <li className="pd-rail-item pd-rail-item-branch pd-rail-fork">
          <span className="pd-node">
            <Icon name="fork" />
          </span>
          <AppLink className="pd-rail-text pier-rail-link" href={threadHref(node.threadId)}>
            {node.title}
          </AppLink>
          <span className="pd-rail-time">{formatTime(node.at)}</span>
        </li>
      )
    case 'Compacted':
      return (
        <li className="pd-rail-item pd-tertiary">
          <span className="pd-node">
            <Icon name="compact" />
          </span>
          <span className="pd-rail-text">Compacted {plural(node.turns, 'turn')}</span>
        </li>
      )
    case 'Child':
      return (
        <li className="pd-rail-item pd-rail-item-branch">
          <span className="pd-node">
            <StatusIcon status={node.status} />
          </span>
          <AppLink className="pd-rail-text pier-rail-link" href={threadHref(node.threadId)}>
            {node.title}
          </AppLink>
        </li>
      )
  }
}
