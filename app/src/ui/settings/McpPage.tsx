import '../settings.css'
import { useAtomValue } from '@effect/atom-react'
import type { Bridge, BridgeCall } from '@pier/protocol'
import { AsyncResult } from 'effect/reactivity'
import { EXPOSURE_LABELS, formatDuration, mcpAtom } from '../../state/mcp.ts'
import { Present } from '../Present.tsx'
import { Failure } from '../Shell.tsx'
import { describeSettingsFailure } from './command.ts'
import { ServersSection } from './ServersSection.tsx'

/** Settings · MCP, from the Bridge board: the pier server, the servers pi uses and the latest calls to pier. */
export function McpPage() {
  const result = useAtomValue(mcpAtom)
  return (
    <>
      <header className="pier-page-head">
        <h1 className="pier-page-title">MCP</h1>
      </header>
      <Failure className="pier-new-error" />
      {AsyncResult.match(result, {
        onInitial: () => <p className="pier-pkg-note pd-shim">Loading…</p>,
        onFailure: ({ cause }) => <p className="pier-pkg-note">{describeSettingsFailure(cause)}</p>,
        onSuccess: ({ value }) => (
          <>
            <BridgeSection bridge={value.bridge} />
            <ServersSection servers={value.servers} checking={value.checking} />
            <RecentCalls calls={value.calls} />
          </>
        ),
      })}
    </>
  )
}

function BridgeSection({ bridge }: { readonly bridge: Bridge }) {
  const running = bridge.url !== null && bridge.error === null
  return (
    <section className="pier-section" aria-labelledby="mcp-bridge">
      <h2 id="mcp-bridge" className="pd-label">
        pier server
      </h2>
      <div className="pd-card">
        <div className="pier-bridge-head">
          <span className="pier-bridge-main">
            <span className="pier-code">{bridge.url ?? 'Not listening'}</span>
            {bridge.error === null ? null : <span className="pier-bridge-note pier-failed">{bridge.error}</span>}
          </span>
          {running ? (
            <span className="pd-badge pd-badge-working">Running</span>
          ) : (
            <span className="pd-badge pd-badge-failed">Stopped</span>
          )}
        </div>
        <table className="pier-bridge-table">
          <thead>
            <tr className="pier-bridge-row pier-bridge-cols">
              <th>Tool</th>
              <th>What it does</th>
              <th>Exposure</th>
              <th>Approval</th>
            </tr>
          </thead>
          <tbody>
            {bridge.tools.map((tool) => (
              <tr key={tool.name} className="pier-bridge-row">
                <td className="pier-bridge-tool">{tool.name}</td>
                <td className="pier-bridge-does">{tool.description}</td>
                <td>{EXPOSURE_LABELS[tool.exposure]}</td>
                <td>
                  {tool.asks.length === 0 ? (
                    <span className="pd-tertiary">None</span>
                  ) : (
                    <span>
                      <span className="pier-code">{tool.asks.join(', ')}</span> asks
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  )
}

/** The latest calls pi made to the pier server, the newest on top. */
function RecentCalls({ calls }: { readonly calls: readonly BridgeCall[] }) {
  return (
    <section className="pier-section" aria-labelledby="mcp-calls">
      <h2 id="mcp-calls" className="pd-label">
        Recent calls
      </h2>
      <div className="pd-card pier-calls">
        {calls.length === 0 ? (
          <p className="pier-calls-none">No calls</p>
        ) : (
          <Present items={calls.slice(0, SHOWN_CALLS)} keyOf={(call) => call.id} enter="pd-up" leave="pd-shrink">
            {(call) => <CallRow call={call} />}
          </Present>
        )}
      </div>
    </section>
  )
}

function CallRow({ call }: { readonly call: BridgeCall }) {
  return (
    <div className="pier-call">
      <span className="pier-call-thread">{call.thread}</span>
      <span className="pier-code">{call.tool}</span>
      <span className="pier-call-ms">{call.ms === null ? '' : formatDuration(call.ms)}</span>
      <span className="pier-call-result">
        {call.state === 'waiting' ? <span className="pd-badge pd-badge-needs pd-pop">Needs you</span> : null}
        {call.state === 'running' ? <span className="pd-shim">Running</span> : null}
        {call.state === 'done' || call.state === 'failed' ? (
          <span className={call.state === 'failed' ? 'pier-call-text pier-failed' : 'pier-call-text'}>
            {call.result}
          </span>
        ) : null}
      </span>
    </div>
  )
}

const SHOWN_CALLS = 4
