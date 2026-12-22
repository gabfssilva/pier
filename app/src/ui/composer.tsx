import './composer.css'
import { useAtomValue } from '@effect/atom-react'
import type {
  Attachment,
  CodemodeSetting,
  ModelInfo,
  ModelRef,
  PermissionMode,
  ThinkingLevel,
  ThreadModel,
} from '@pier/protocol'
import { Option } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { type ClipboardEvent, type DragEvent, useRef, useState } from 'react'
import { modelSettingsAtom } from '../state/atoms.ts'
import { type ModelChoice, modelLabel } from '../state/models.ts'
import { Icon } from './glyphs.tsx'
import { Menu, MenuItem, MenuLabel, MenuSeparator } from './Menu.tsx'
import { ModelPicker } from './ModelPicker.tsx'
import { Present } from './Present.tsx'
import { useChangedSinceMount, usePresence } from './presence.ts'

/** A file picked, pasted or dropped into a composer, with a preview when it is an image. */
export type Draft = { readonly id: string; readonly attachment: Attachment; readonly preview: string | null }

/** The files of a composer and the handlers that add them: the attach button, paste, and drag and drop. */
export function useAttachments() {
  const [drafts, setDrafts] = useState<readonly Draft[]>([])
  const [dragging, setDragging] = useState(0)
  const input = useRef<HTMLInputElement>(null)

  async function add(files: readonly File[]) {
    const read = await Promise.all(files.map(readFile))
    setDrafts((current) => [...current, ...read])
  }

  return {
    drafts,
    dragging: dragging > 0,
    clear: () => setDrafts([]),
    remove: (id: string) => setDrafts((current) => current.filter((draft) => draft.id !== id)),
    openPicker: () => input.current?.click(),
    fileInput: (
      <input
        ref={input}
        className="pier-file-input"
        type="file"
        multiple
        onChange={(event) => {
          void add([...(event.target.files ?? [])])
          event.target.value = ''
        }}
      />
    ),
    dropTarget: {
      onDragEnter: (event: DragEvent) => {
        if (!event.dataTransfer.types.includes('Files')) return
        event.preventDefault()
        setDragging((count) => count + 1)
      },
      onDragOver: (event: DragEvent) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault()
      },
      onDragLeave: () => setDragging((count) => Math.max(0, count - 1)),
      onDrop: (event: DragEvent) => {
        event.preventDefault()
        setDragging(0)
        void add([...event.dataTransfer.files])
      },
    },
    onPaste: (event: ClipboardEvent) => {
      const files = [...event.clipboardData.files]
      if (files.length === 0) return
      event.preventDefault()
      void add(files)
    },
  }
}

function readFile(file: File): Promise<Draft> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onerror = () => reject(reader.error)
    reader.onload = () => {
      const url = typeof reader.result === 'string' ? reader.result : ''
      const mimeType = file.type === '' ? 'application/octet-stream' : file.type
      resolve({
        id: crypto.randomUUID(),
        attachment: { name: file.name, mimeType, data: url.slice(url.indexOf(',') + 1) },
        preview: mimeType.startsWith('image/') ? url : null,
      })
    }
    reader.readAsDataURL(file)
  })
}

export function AttachmentChips({
  drafts,
  onRemove,
}: {
  readonly drafts: readonly Draft[]
  readonly onRemove: (id: string) => void
}) {
  return (
    <div className="pier-chips">
      <Present items={drafts} keyOf={(draft) => draft.id} enter="pier-chip-in" leave="pier-chip-out">
        {(draft) => (
          <span className={draft.preview === null ? 'pier-chip pier-chip-file' : 'pier-chip'}>
            {draft.preview === null ? (
              <Icon name="file" size="sm" className="pd-muted" />
            ) : (
              <img className="pier-chip-thumb" src={draft.preview} alt="" />
            )}
            <span className="pier-chip-name">{draft.attachment.name}</span>
            <button
              type="button"
              className="pier-chip-remove"
              aria-label={`Remove ${draft.attachment.name}`}
              onClick={() => onRemove(draft.id)}
            >
              <Icon name="close" size="xs" />
            </button>
          </span>
        )}
      </Present>
    </div>
  )
}

export function DropOverlay({ dragging }: { readonly dragging: boolean }) {
  const presence = usePresence(dragging)
  return presence.shown ? (
    <div
      className={presence.leaving ? 'pier-drop pd-leave' : 'pier-drop pd-up'}
      aria-hidden="true"
      onAnimationEnd={presence.onAnimationEnd}
    >
      <Icon name="drop" />
      <span>Drop to attach</span>
    </div>
  ) : null
}

/**
 * The options button and its menu: permission and codemode, each with its current value checked. While Auto-approve is
 * on the button carries a dot.
 */
export function OptionsMenu({
  permission,
  codemode,
  onPermission,
  onCodemode,
}: {
  readonly permission: PermissionMode
  /** Whether codemode is on, by the thread's own choice or the project's default. */
  readonly codemode: boolean
  readonly onPermission: (mode: PermissionMode) => void
  readonly onCodemode: (setting: CodemodeSetting) => void
}) {
  const auto = permission === 'auto'
  return (
    <Menu
      label="Permission and codemode"
      side="above"
      trigger={(props) => (
        <button
          type="button"
          className={auto ? 'pd-btn pd-btn-icon pd-btn-dot' : 'pd-btn pd-btn-icon'}
          aria-label={auto ? 'Permission and codemode: Auto-approve' : 'Permission and codemode'}
          {...props}
        >
          <Icon name="options" />
        </button>
      )}
    >
      <MenuLabel>Permission</MenuLabel>
      <MenuItem checked={!auto} onSelect={() => onPermission('ask')}>
        Ask first
      </MenuItem>
      <MenuItem checked={auto} onSelect={() => onPermission('auto')}>
        Auto-approve
      </MenuItem>
      <MenuSeparator />
      <MenuLabel>Codemode</MenuLabel>
      <MenuItem checked={codemode} onSelect={() => onCodemode('on')}>
        On
      </MenuItem>
      <MenuItem checked={!codemode} onSelect={() => onCodemode('off')}>
        Off
      </MenuItem>
    </Menu>
  )
}

/** The model button, and beside it the thinking button while the selected model has more than one level. */
export function ModelControls({
  model,
  onChange,
}: {
  readonly model: ThreadModel
  readonly onChange: (model: ModelRef, level: ThinkingLevel | null) => void
}) {
  return (
    <>
      <ModelMenu model={model} onChange={onChange} />
      <ThinkingMenu model={model} onChange={onChange} />
    </>
  )
}

/** The model button and its picker of the models pi can use now. */
function ModelMenu({
  model,
  onChange,
}: {
  readonly model: ThreadModel
  readonly onChange: (model: ModelRef, level: ThinkingLevel | null) => void
}) {
  const settings = Option.getOrNull(AsyncResult.value(useAtomValue(modelSettingsAtom)))
  const label = modelLabel(model)

  function pick(choice: ModelChoice) {
    const kept = model.level !== null && (choice.info === null || levelsOf(choice.info).includes(model.level))
    onChange(choice.ref, kept ? model.level : null)
  }

  return (
    <Menu
      label="Model"
      side="above"
      align="end"
      className="pier-model-picker"
      trigger={(props) => (
        <button
          type="button"
          className="pd-btn pd-btn-pill pier-shrink-pill"
          aria-label={`Model: ${label.head}${label.name}`}
          {...props}
        >
          <span className="pier-pill-label">
            {label.head}
            <span className="pier-pill-text">{label.name}</span>
          </span>
        </button>
      )}
    >
      {settings === null ? null : <ModelPicker settings={settings} selected={model.selected} onPick={pick} />}
    </Menu>
  )
}

/**
 * The thinking button and its menu of the selected model's levels. It grows in beside the model button when a model
 * with levels is picked and shrinks away, still showing the old level, when one without is.
 */
function ThinkingMenu({
  model,
  onChange,
}: {
  readonly model: ThreadModel
  readonly onChange: (model: ModelRef, level: ThinkingLevel | null) => void
}) {
  const selected = model.selected?.ref ?? null
  const open = selected !== null && model.levels.length > 1
  const presence = usePresence(open)
  const appeared = useChangedSinceMount(open)
  const [shownLevel, setShownLevel] = useState(model.level)
  if (open && model.level !== shownLevel) setShownLevel(model.level)
  const level = open ? model.level : shownLevel
  const swapped = useChangedSinceMount(level)
  if (!presence.shown) return null
  const text = level ?? 'Default'

  return (
    <span
      className={
        presence.leaving
          ? 'pier-thinking pier-thinking-out'
          : appeared
            ? 'pier-thinking pier-thinking-in'
            : 'pier-thinking'
      }
      onAnimationEnd={presence.onAnimationEnd}
    >
      <Menu
        label="Thinking level"
        side="above"
        align="end"
        trigger={(props) => (
          <button type="button" className="pd-btn pd-btn-pill" aria-label={`Thinking level: ${text}`} {...props}>
            <Brain level={level} />
            <span key={text} className={swapped ? 'pd-fade' : undefined}>
              {text}
            </span>
          </button>
        )}
      >
        <MenuLabel>Thinking level</MenuLabel>
        {model.levels.map((option) => (
          <MenuItem
            key={option}
            lead={<Brain level={option} size="sm" />}
            checked={model.level === option}
            onSelect={() => {
              if (selected !== null) onChange(selected, option)
            }}
          >
            {option}
          </MenuItem>
        ))}
      </Menu>
    </span>
  )
}

/** The brain glyph, filled as far as the level thinks. */
function Brain({ level, size = 'md' }: { readonly level: ThinkingLevel | null; readonly size?: 'md' | 'sm' }) {
  return (
    <Icon
      name="thinking"
      size={size}
      className={level === null || level === 'off' ? 'pd-thinking' : `pd-thinking pd-thinking-${level}`}
    />
  )
}

const ALL_LEVELS: readonly ThinkingLevel[] = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']

/** The thinking levels a model takes, before pi has said which ones it supports. */
export function levelsOf(info: ModelInfo): readonly ThinkingLevel[] {
  return info.reasoning || info.virtual ? ALL_LEVELS : ['off']
}

/** Send while there is something to send, Stop while pi works and the box is empty. */
export function SendButton(
  props:
    | { readonly state: 'idle' | 'ready'; readonly onSend: () => void }
    | { readonly state: 'stop'; readonly onStop: () => void },
) {
  if (props.state === 'stop') {
    return (
      <button
        type="button"
        className="pd-send pd-send-stop"
        aria-label="Stop"
        aria-keyshortcuts="Meta+Period"
        onClick={props.onStop}
      />
    )
  }
  return (
    <button
      type="button"
      className={props.state === 'ready' ? 'pd-send pd-send-ready' : 'pd-send'}
      aria-label="Send"
      disabled={props.state === 'idle'}
      onClick={props.onSend}
    >
      <Icon name="send" size="sm" />
    </button>
  )
}
