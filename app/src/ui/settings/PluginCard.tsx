import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { ImportPart, MarketplacePlugin, PluginPreview } from '@pier/protocol'
import { AsyncResult } from 'effect/reactivity'
import { type ReactNode, useState } from 'react'
import type { ImportProgress } from '../../state/packages.ts'
import { importAtom, pluginKey, previewAtom } from '../../state/packages.ts'
import { Icon, StatusIcon } from '../glyphs.tsx'
import { Busy } from './bits.tsx'
import { describeSettingsFailure } from './command.ts'

type Phase = 'idle' | 'busy' | 'done' | 'failed'

/** A plugin as the import would write it: each part, the pi resource it becomes, and the install with its progress. */
export function PluginCard({ plugin }: { readonly plugin: MarketplacePlugin }) {
  const key = pluginKey(plugin.ref)
  const title = `plugin-${key.replaceAll('\u0000', '-')}`
  return (
    <article className="pd-card pier-plugin" aria-labelledby={title}>
      {plugin.blocked === null ? (
        <Previewed plugin={plugin} id={title} />
      ) : (
        <>
          <Header plugin={plugin} id={title} version={plugin.version} />
          <div className="pier-plugin-row pier-plugin-wide">
            <StatusIcon status="failed" labelled={false} className="pier-step" />
            <span className="pd-muted">{plugin.blocked}</span>
          </div>
        </>
      )}
    </article>
  )
}

function Previewed({ plugin, id }: { readonly plugin: MarketplacePlugin; readonly id: string }) {
  const key = pluginKey(plugin.ref)
  const preview = useAtomValue(previewAtom(key))
  const progress = useAtomValue(importAtom(key))
  const start = useAtomSet(importAtom(key))
  const [approved, setApproved] = useState(false)
  const phase: Phase = AsyncResult.isInitial(progress)
    ? progress.waiting
      ? 'busy'
      : 'idle'
    : AsyncResult.isFailure(progress)
      ? 'failed'
      : progress.waiting
        ? 'busy'
        : 'done'
  const steps: ImportProgress = AsyncResult.isSuccess(progress) ? progress.value : {}

  return AsyncResult.match(preview, {
    onInitial: () => (
      <>
        <Header plugin={plugin} id={id} version={plugin.version} />
        <div className="pier-plugin-row pier-plugin-wide">
          <span className="pd-shim">Loading…</span>
        </div>
      </>
    ),
    onFailure: ({ cause }) => (
      <>
        <Header plugin={plugin} id={id} version={plugin.version} />
        <div className="pier-plugin-row pier-plugin-wide">
          <StatusIcon status="failed" labelled={false} className="pier-step" />
          <span className="pd-muted">{describeSettingsFailure(cause)}</span>
        </div>
      </>
    ),
    onSuccess: ({ value }) => {
      const servers = value.mcpServers.map((server) => server.name)
      const writable = value.skills + value.commands + value.agents + servers.length > 0
      const installed = plugin.installed || phase === 'done'
      const locked = servers.length > 0 && !approved
      return (
        <>
          <Header
            plugin={plugin}
            id={id}
            version={value.version ?? plugin.version}
            action={
              phase === 'busy' ? (
                <Busy label="Installing" />
              ) : installed ? (
                <span
                  className={
                    phase === 'done'
                      ? 'pd-badge pd-badge-done pd-pop pier-installed'
                      : 'pd-badge pd-badge-done pier-installed'
                  }
                >
                  Installed
                </span>
              ) : (
                <button
                  type="button"
                  className="pd-btn pd-btn-primary"
                  disabled={!writable || locked}
                  title={writable ? undefined : 'Nothing to import'}
                  onClick={() => start(approved ? servers : [])}
                >
                  Install
                </button>
              )
            }
          />
          {rowsOf(value).map((row) => (
            <PartRow key={row.label} row={row} step={stepOf(row.part, steps, phase)} />
          ))}
          <ServersRow
            preview={value}
            step={servers.length > 0 && (approved || phase !== 'idle') ? stepOf('mcpServers', steps, phase) : null}
            state={
              installed && (phase === 'done' || value.added.length > 0) ? 'added' : approved ? 'approved' : 'pending'
            }
            onApprove={() => setApproved(true)}
          />
          {AsyncResult.isFailure(progress) ? (
            <div className="pier-plugin-row pier-plugin-wide pd-up">
              <StatusIcon status="failed" labelled={false} className="pier-step" />
              <span className="pd-muted">{describeSettingsFailure(progress.cause)}</span>
            </div>
          ) : null}
        </>
      )
    },
  })
}

function Header({
  plugin,
  id,
  version,
  action = null,
}: {
  readonly plugin: MarketplacePlugin
  readonly id: string
  readonly version: string | null
  readonly action?: ReactNode
}) {
  return (
    <div className="pier-plugin-head">
      <h3 id={id} className="pier-plugin-name">
        {plugin.ref.plugin}
      </h3>
      {version === null ? null : <span className="pier-plugin-version">{version}</span>}
      <span className="pier-grow" />
      <span className="pier-plugin-market">{plugin.ref.marketplace}</span>
      {action}
    </div>
  )
}

type Row = {
  readonly part: ImportPart | null
  readonly label: string
  readonly count: number
  readonly target: ReactNode
}

function rowsOf(preview: PluginPreview): readonly Row[] {
  const notImported = <span className="pd-badge">Not imported</span>
  const rows: readonly Row[] = [
    { part: 'skills', label: 'Skills', count: preview.skills, target: 'pi skills' },
    { part: 'commands', label: 'Commands', count: preview.commands, target: 'prompt templates' },
    { part: 'agents', label: 'Agents', count: preview.agents, target: <span className="pier-code">.pi/agents</span> },
    { part: null, label: 'Hooks', count: preview.hooks, target: notImported },
    { part: null, label: 'Extensions', count: preview.extensions, target: notImported },
  ]
  return rows.filter((row) => row.count > 0)
}

function PartRow({ row, step }: { readonly row: Row; readonly step: ReactNode }) {
  return (
    <div className="pier-plugin-row">
      <span>{row.label}</span>
      <span className="pier-plugin-count">{row.count}</span>
      <Icon name="arrow" size="xs" className="pd-tertiary" />
      <span className="pier-plugin-target">{row.target}</span>
      <span className="pier-plugin-end">{row.part === null ? null : step}</span>
    </div>
  )
}

function ServersRow({
  preview,
  step,
  state,
  onApprove,
}: {
  readonly preview: PluginPreview
  readonly step: ReactNode
  readonly state: 'pending' | 'approved' | 'added'
  readonly onApprove: () => void
}) {
  const count = preview.mcpServers.length
  const file = <span className="pier-code">mcp.json</span>
  const target =
    count === 0 ? (
      <span className="pd-tertiary">Nothing to add</span>
    ) : state === 'added' ? (
      <span>Added to {file}</span>
    ) : state === 'approved' ? (
      <span className="pd-muted">Approved</span>
    ) : (
      <>
        <StatusIcon status="needs-you" className="pier-step" />
        <span title={preview.mcpServers.map((server) => `${server.name}: ${server.transport}`).join('\n')}>
          Needs approval
        </span>
      </>
    )
  return (
    <div className="pier-plugin-row">
      <span>{count === 1 ? 'MCP server' : 'MCP servers'}</span>
      <span className="pier-plugin-count">{count}</span>
      <Icon name="arrow" size="xs" className="pd-tertiary" />
      <span className="pier-plugin-target">{target}</span>
      <span className="pier-plugin-end">
        {count > 0 && state === 'pending' ? (
          <button type="button" className="pd-btn pd-btn-secondary pd-btn-sm pier-approve" onClick={onApprove}>
            Approve
          </button>
        ) : (
          step
        )}
      </span>
    </div>
  )
}

/** A part's icon while the import runs: queued until pier reaches it, then working, then drawn done. */
function stepOf(part: ImportPart | null, steps: ImportProgress, phase: Phase): ReactNode {
  if (part === null || phase === 'idle') return null
  const state = steps[part]
  if (state === 'done')
    return <StatusIcon status="done" draw={phase === 'busy' || phase === 'done'} className="pier-step" />
  if (state === 'working') return <StatusIcon status="working" className="pier-step" />
  return phase === 'busy' ? <StatusIcon status="queued" className="pier-step" /> : null
}
