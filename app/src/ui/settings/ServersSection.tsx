import type { McpServer, ServerInput, ToolExposure } from '@pier/protocol'
import { Option } from 'effect'
import { useState } from 'react'
import {
  EXPOSURE_LABELS,
  EXPOSURES,
  formatPairs,
  joinCommand,
  mcpCommand,
  parsePairs,
  splitCommand,
  TOOL_EXPOSURES,
  toolsText,
} from '../../state/mcp.ts'
import { Icon } from '../glyphs.tsx'
import { Menu, MenuItem } from '../Menu.tsx'
import { Present } from '../Present.tsx'
import { Segmented } from '../Segmented.tsx'
import { Busy } from './bits.tsx'
import { useSettingsCommand } from './command.ts'

/** The servers in pi's `mcp.json`: each with its exposure, opening to its state and tools; and the form to add one. */
export function ServersSection({
  servers,
  checking,
}: {
  readonly servers: readonly McpServer[]
  readonly checking: boolean
}) {
  const [adding, setAdding] = useState(false)
  return (
    <section className="pier-section" aria-labelledby="mcp-servers">
      <div className="pier-mcp-head">
        <h2 id="mcp-servers" className="pier-mcp-label">
          Servers pi uses
        </h2>
        <button
          type="button"
          className="pd-btn pd-btn-secondary pd-btn-sm pier-add"
          aria-expanded={adding}
          onClick={() => setAdding(true)}
        >
          <Icon name="plus" size="sm" className="pd-muted" />
          Add server
        </button>
      </div>
      <div className="pier-servers">
        {adding ? <ServerForm server={null} onClose={() => setAdding(false)} /> : null}
        {servers.length === 0 ? (
          <p className="pier-pkg-note">No servers</p>
        ) : (
          <div className="pd-card pier-pkg-list">
            <Present items={servers} keyOf={(server) => server.name} enter="pd-up" leave="pd-shrink">
              {(server) => <ServerRow server={server} checking={checking} />}
            </Present>
          </div>
        )}
      </div>
    </section>
  )
}

function ServerRow({ server, checking }: { readonly server: McpServer; readonly checking: boolean }) {
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const setExposure = useSettingsCommand(mcpCommand.setExposure)
  const setToolExposure = useSettingsCommand(mcpCommand.setToolExposure)
  const remove = useSettingsCommand(mcpCommand.remove)
  const check = useSettingsCommand(mcpCommand.check)
  const signIn = useSettingsCommand(mcpCommand.signIn)

  async function run(label: string, work: () => Promise<Option.Option<unknown>>) {
    setBusy(label)
    await work()
    setBusy(null)
  }

  if (editing) return <ServerForm server={server} onClose={() => setEditing(false)} />
  const tools = server.check?.tools ?? []
  return (
    <div>
      <div className="pier-server-row">
        <button type="button" className="pier-server-open" aria-expanded={open} onClick={() => setOpen(!open)}>
          <span className="pier-server-name">{server.name}</span>
          <span className="pier-server-tools">{toolsText(server, checking)}</span>
        </button>
        <ExposureSelect
          label={`Exposure for ${server.name}`}
          value={server.exposure}
          options={EXPOSURES}
          onChange={(exposure) => void setExposure({ payload: { name: server.name, exposure } })}
        />
      </div>
      <div className="pd-fold" data-open={open}>
        <div>
          <div className="pier-pkg-detail">
            <div className="pier-res">
              <span className="pier-res-kind">State</span>
              <span className="pier-res-name">
                {checking && server.check === null ? <Busy label="Checking" /> : <StateText server={server} />}
              </span>
              {server.check?.state === 'needs-auth' ? (
                <button
                  type="button"
                  className="pd-btn pd-btn-secondary pd-btn-sm"
                  onClick={() => void signIn({ payload: { name: server.name } })}
                >
                  Sign in
                </button>
              ) : null}
            </div>
            <div className="pier-res">
              <span className="pier-res-kind">{server.transport._tag === 'Http' ? 'URL' : 'Command'}</span>
              <span className="pier-res-name pier-code">
                {server.transport._tag === 'Http'
                  ? server.transport.url
                  : joinCommand([server.transport.command, ...server.transport.args])}
              </span>
            </div>
            {tools.map((tool, index) => (
              <div key={tool.name} className="pier-res">
                <span className="pier-res-kind">{index === 0 ? 'Tools' : ''}</span>
                <span className="pier-res-name pier-code">{tool.name}</span>
                <ExposureSelect
                  label={`Exposure for ${tool.name}`}
                  value={tool.exposure}
                  options={TOOL_EXPOSURES}
                  onChange={(exposure) =>
                    void setToolExposure({ payload: { server: server.name, tool: tool.name, exposure } })
                  }
                />
              </div>
            ))}
            <div className="pier-pkg-actions">
              <span className="pier-grow" />
              {busy === null ? null : <Busy label={busy} />}
              <button
                type="button"
                className="pd-btn pd-btn-secondary pd-btn-sm"
                disabled={busy !== null || checking}
                onClick={() => void run('Checking', () => check({ payload: undefined }))}
              >
                Check again
              </button>
              <button
                type="button"
                className="pd-btn pd-btn-secondary pd-btn-sm"
                disabled={busy !== null}
                onClick={() => setEditing(true)}
              >
                Edit
              </button>
              <button
                type="button"
                className="pd-btn pd-btn-secondary pd-btn-sm"
                disabled={busy !== null}
                onClick={() => void run('Removing', () => remove({ payload: { name: server.name } }))}
              >
                Remove
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}

function StateText({ server }: { readonly server: McpServer }) {
  const check = server.check
  if (check === null) return <span className="pd-tertiary">Not checked yet</span>
  switch (check.state) {
    case 'connected':
      return <span className="pd-badge pd-badge-done">Connected</span>
    case 'needs-auth':
      return <span className="pd-badge pd-badge-needs">Needs sign-in</span>
    case 'failed':
      return <span className="pier-failed">{check.error ?? 'pi could not connect to it.'}</span>
    case 'disabled':
      return <span className="pd-badge">Off</span>
    case 'connecting':
      return <Busy label="Connecting" />
    default:
      return <span className="pd-tertiary">{check.error ?? 'Not connected'}</span>
  }
}

function ExposureSelect<T extends ToolExposure>({
  label,
  value,
  options,
  onChange,
}: {
  readonly label: string
  readonly value: T
  readonly options: readonly T[]
  readonly onChange: (value: T) => void
}) {
  return (
    <Menu
      label={label}
      align="end"
      trigger={(props) => (
        <button
          type="button"
          className="pier-select pier-exposure"
          aria-label={`${label}: ${EXPOSURE_LABELS[value]}`}
          {...props}
        >
          <span>{EXPOSURE_LABELS[value]}</span>
          <Icon name="caret-down" className="pd-muted" />
        </button>
      )}
    >
      {options.map((option) => (
        <MenuItem key={option} checked={option === value} onSelect={() => option !== value && onChange(option)}>
          {EXPOSURE_LABELS[option]}
        </MenuItem>
      ))}
    </Menu>
  )
}

type Kind = 'command' | 'url'

const KINDS: readonly { readonly value: Kind; readonly label: string }[] = [
  { value: 'command', label: 'Command' },
  { value: 'url', label: 'URL' },
]

/** Adds a server, or edits `server`; the fields it does not show stay as they are in `mcp.json`. */
function ServerForm({ server, onClose }: { readonly server: McpServer | null; readonly onClose: () => void }) {
  const save = useSettingsCommand(mcpCommand.save)
  const transport = server?.transport ?? null
  const [name, setName] = useState(server?.name ?? '')
  const [kind, setKind] = useState<Kind>(transport?._tag === 'Http' ? 'url' : 'command')
  const [command, setCommand] = useState(
    transport?._tag === 'Stdio' ? joinCommand([transport.command, ...transport.args]) : '',
  )
  const [url, setUrl] = useState(transport?._tag === 'Http' ? transport.url : '')
  const [env, setEnv] = useState(transport?._tag === 'Stdio' ? formatPairs(transport.env, '=') : '')
  const [headers, setHeaders] = useState(transport?._tag === 'Http' ? formatPairs(transport.headers, ':') : '')
  const [exposure, setExposure] = useState(server?.exposure ?? 'codemode')
  const [busy, setBusy] = useState(false)

  const words = splitCommand(command)
  const [program, ...args] = words
  const input: ServerInput | null =
    !NAME.test(name.trim()) || (kind === 'command' ? program === undefined : !/^https?:\/\/\S+$/.test(url.trim()))
      ? null
      : {
          name: name.trim(),
          description: server?.description ?? null,
          exposure,
          transport:
            kind === 'url' || program === undefined
              ? { _tag: 'Http', url: url.trim(), headers: parsePairs(headers, ':') }
              : {
                  _tag: 'Stdio',
                  command: program,
                  args,
                  env: parsePairs(env, '='),
                  cwd: transport?._tag === 'Stdio' ? transport.cwd : null,
                },
        }

  async function submit(value: ServerInput) {
    setBusy(true)
    const done = await save({ payload: { previous: server?.name ?? null, server: value } })
    setBusy(false)
    if (Option.isSome(done)) onClose()
  }

  return (
    <form
      className={server === null ? 'pd-card pier-server-form pd-up' : 'pier-server-form pd-up'}
      aria-label={server === null ? 'Add server' : `Edit ${server.name}`}
      onSubmit={(event) => {
        event.preventDefault()
        if (input !== null && !busy) void submit(input)
      }}
    >
      <label className="pier-form-row">
        <span className="pier-res-kind">Name</span>
        <span className="pd-field pier-grow">
          <input
            // biome-ignore lint/a11y/noAutofocus: the form opens from Add server or Edit, to be typed into at once
            autoFocus
            placeholder="memory"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
        </span>
      </label>
      <div className="pier-form-row">
        <span className="pier-res-kind">Runs</span>
        <Segmented label="How pi reaches it" options={KINDS} value={kind} onChange={setKind} />
      </div>
      {kind === 'command' ? (
        <>
          <label className="pier-form-row">
            <span className="pier-res-kind">Command</span>
            <span className="pd-field pier-grow pier-form-mono">
              <input
                placeholder="npx -y @modelcontextprotocol/server-memory"
                value={command}
                onChange={(event) => setCommand(event.target.value)}
              />
            </span>
          </label>
          <label className="pier-form-row pier-form-top">
            <span className="pier-res-kind">Environment</span>
            <textarea
              className="pier-form-area"
              rows={2}
              placeholder="NAME=value"
              value={env}
              onChange={(event) => setEnv(event.target.value)}
            />
          </label>
        </>
      ) : (
        <>
          <label className="pier-form-row">
            <span className="pier-res-kind">URL</span>
            <span className="pd-field pier-grow pier-form-mono">
              <input
                placeholder="https://example.com/mcp"
                value={url}
                onChange={(event) => setUrl(event.target.value)}
              />
            </span>
          </label>
          <label className="pier-form-row pier-form-top">
            <span className="pier-res-kind">Headers</span>
            <textarea
              className="pier-form-area"
              rows={2}
              placeholder="Name: value"
              value={headers}
              onChange={(event) => setHeaders(event.target.value)}
            />
          </label>
        </>
      )}
      <div className="pier-form-row">
        <span className="pier-res-kind">Exposure</span>
        <ExposureSelect label="Exposure" value={exposure} options={EXPOSURES} onChange={setExposure} />
      </div>
      <div className="pier-form-foot">
        {busy ? (
          <Busy label="Saving" />
        ) : (
          <>
            <button type="button" className="pd-btn" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="pd-btn pd-btn-primary" disabled={input === null}>
              {server === null ? 'Add server' : 'Save'}
            </button>
          </>
        )}
      </div>
    </form>
  )
}

const NAME = /^[A-Za-z0-9_-]+$/
