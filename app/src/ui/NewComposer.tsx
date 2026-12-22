import { useAtomValue } from '@effect/atom-react'
import type {
  CodemodeSetting,
  ModelInfo,
  ModelRef,
  PermissionMode,
  Project,
  ThinkingLevel,
  ThreadGuide,
  ThreadModel,
} from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type KeyboardEvent, useEffect, useRef, useState } from 'react'
import { command, composerDefaultsAtom, modelSettingsAtom } from '../state/atoms.ts'
import { useCommand } from '../state/commands.ts'
import { pickFolder } from '../state/connection.ts'
import { draftPercent, sameModel } from '../state/models.ts'
import {
  AttachmentChips,
  DropOverlay,
  levelsOf,
  ModelControls,
  OptionsMenu,
  SendButton,
  useAttachments,
} from './composer.tsx'
import { Chevron, ContextRing, Icon, Square } from './glyphs.tsx'
import { threadHref, useOpen } from './links.tsx'
import { Menu, MenuItem, MenuSeparator } from './Menu.tsx'
import { usePresence } from './presence.ts'

export type Where = 'local' | 'worktree'

/** A folder of the picker: a project, or the folder in the address when it isn't one. */
export type FolderChoice = Pick<Project, 'path' | 'name' | 'color'>

type PickedModel = { readonly ref: ModelRef; readonly level: ThinkingLevel | null }

export function FolderPicker({
  current,
  folders,
  onPick,
}: {
  readonly current: FolderChoice | null
  readonly folders: readonly FolderChoice[]
  readonly onPick: (path: string) => void
}) {
  const addProject = useCommand(command.addProject)

  async function onAddFolder() {
    const path = await pickFolder()
    if (path === null) return
    const added = await addProject({ payload: { path } })
    if (Option.isSome(added)) onPick(added.value)
  }

  return (
    <Menu
      label="Folder"
      trigger={(props) => (
        <button type="button" className="pier-picker" aria-label={`Folder: ${current?.name ?? 'none'}`} {...props}>
          {current === null ? null : <Square color={current.color} />}
          <span>{current?.name ?? 'Choose a folder'}</span>
          <Chevron className="pier-caret" />
        </button>
      )}
    >
      {folders.map((folder) => (
        <MenuItem
          key={folder.path}
          lead={<Square color={folder.color} />}
          checked={folder.path === current?.path}
          onSelect={() => onPick(folder.path)}
        >
          {folder.name}
        </MenuItem>
      ))}
      {folders.length === 0 ? null : <MenuSeparator />}
      <MenuItem lead={<Icon name="plus" size="sm" />} onSelect={() => void onAddFolder()}>
        Add folder…
      </MenuItem>
    </Menu>
  )
}

/**
 * The New thread card: the first message and the settings the thread starts with. A thread started to create a
 * workflow or a trigger names its `guide`, and `examples` are prompts the user can start from.
 */
export function NewComposer({
  path,
  where,
  branch,
  placeholder = 'Ask pi anything…',
  guide,
  examples = [],
}: {
  readonly path: string
  readonly where: Where
  readonly branch: string | null
  readonly placeholder?: string
  readonly guide?: ThreadGuide
  readonly examples?: readonly string[]
}) {
  const defaults = Option.getOrNull(AsyncResult.value(useAtomValue(composerDefaultsAtom(path))))
  const settings = Option.getOrNull(AsyncResult.value(useAtomValue(modelSettingsAtom)))
  const [text, setText] = useState('')
  const [picked, setPicked] = useState<PickedModel | null>(null)
  const [permission, setPermission] = useState<PermissionMode | null>(null)
  const [codemode, setCodemode] = useState<CodemodeSetting>('default')
  const [sending, setSending] = useState(false)
  const files = useAttachments()
  const start = useCommand(command.startThread)
  const open = useOpen()
  const input = useRef<HTMLTextAreaElement>(null)
  useEffect(() => input.current?.focus(), [])

  const model = picked === null ? (defaults?.model ?? null) : pickedModel(picked, settings?.models ?? [])
  const mode = permission ?? defaults?.permission ?? 'ask'
  const ready = (text.trim().length > 0 || files.drafts.length > 0) && defaults !== null && !sending
  const window = settings?.models.find((info) => sameModel(info, model?.selected?.ref ?? null))?.contextWindow ?? 0
  const used = draftPercent(
    text,
    files.drafts.map((draft) => draft.attachment),
    window,
  )

  async function send() {
    if (!ready) return
    setSending(true)
    const started = await start({
      payload: {
        thread: {
          cwd: path,
          text: text.trim(),
          attachments: files.drafts.map((draft) => draft.attachment),
          placement: where === 'worktree' ? { _tag: 'Worktree', base: branch } : { _tag: 'Local', branch },
          model: model?.selected?.ref ?? null,
          level: model?.level ?? null,
          permission: mode,
          codemode,
          ...(guide === undefined ? {} : { guide }),
        },
      },
    })
    setSending(false)
    if (Option.isSome(started)) open({ href: threadHref(started.value), replace: true })
  }

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return
    event.preventDefault()
    void send()
  }

  function startFrom(example: string) {
    setText(example)
    const field = input.current
    field?.focus()
    requestAnimationFrame(() => field?.setSelectionRange(example.length, example.length))
  }

  return (
    <>
      <div className="pier-new-card" {...files.dropTarget}>
        <div className="pier-new-input">
          <AttachmentChips drafts={files.drafts} onRemove={files.remove} />
          <label htmlFor="pier-new-message" className="pd-sr">
            Message
          </label>
          <textarea
            ref={input}
            id="pier-new-message"
            className="pd-composer-input"
            placeholder={placeholder}
            value={text}
            onChange={(event) => setText(event.target.value)}
            onKeyDown={onKeyDown}
            onPaste={files.onPaste}
          />
        </div>
        <div className="pd-composer-bar">
          <button type="button" className="pd-btn pd-btn-icon" aria-label="Attach files" onClick={files.openPicker}>
            <Icon name="plus" />
          </button>
          {files.fileInput}
          <OptionsMenu
            permission={mode}
            codemode={codemode === 'default' ? defaults?.codemodeDefault === true : codemode === 'on'}
            onPermission={setPermission}
            onCodemode={setCodemode}
          />
          <span className="pd-spacer" />
          {model === null ? null : <ModelControls model={model} onChange={(ref, level) => setPicked({ ref, level })} />}
          <ContextRing percent={used} />
          <SendButton state={ready ? 'ready' : 'idle'} onSend={() => void send()} />
        </div>
        <DropOverlay dragging={files.dragging} />
      </div>
      <Examples examples={examples} shown={text.trim() === ''} onPick={startFrom} />
    </>
  )
}

/** Prompts to start from, while the message is empty. */
function Examples({
  examples,
  shown,
  onPick,
}: {
  readonly examples: readonly string[]
  readonly shown: boolean
  readonly onPick: (example: string) => void
}) {
  const presence = usePresence(shown && examples.length > 0)
  return presence.shown ? (
    <div
      className={presence.leaving ? 'pier-new-examples pd-leave' : 'pier-new-examples'}
      onAnimationEnd={presence.onAnimationEnd}
    >
      {examples.map((example) => (
        <button key={example} type="button" className="pier-new-example pd-up" onClick={() => onPick(example)}>
          {example}
        </button>
      ))}
    </div>
  ) : null
}

function pickedModel(picked: PickedModel, models: readonly ModelInfo[]): ThreadModel {
  const info = models.find((model) => sameModel(model, picked.ref))
  return {
    selected: { ref: picked.ref, name: info?.name ?? picked.ref.id },
    level: picked.level,
    levels: info === undefined ? [] : levelsOf(info),
    routed: null,
  }
}
