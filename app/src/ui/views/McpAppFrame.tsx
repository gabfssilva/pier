import { useAtomSet, useAtomValue } from '@effect/atom-react'
import type { McpApp, ThreadId } from '@pier/protocol'
import { Exit, Option, Schema } from 'effect'
import { AsyncResult } from 'effect/reactivity'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { ToolStep } from '../../state/timeline.ts'
import { describeViewFailure, mcpAppAtom, viewCommand } from '../../state/views.ts'
import { Icon } from '../glyphs.tsx'

/** The app an MCP server gives a call, if it gives one. */
export function McpAppFrames({
  threadId,
  calls,
  working,
}: {
  readonly threadId: ThreadId
  readonly calls: readonly ToolStep[]
  readonly working: boolean
}) {
  return calls.map((call) => <McpAppSlot key={call.id} threadId={threadId} callId={call.id} working={working} />)
}

function McpAppSlot({
  threadId,
  callId,
  working,
}: {
  readonly threadId: ThreadId
  readonly callId: string
  readonly working: boolean
}) {
  const app = Option.getOrNull(AsyncResult.value(useAtomValue(mcpAppAtom({ threadId, callId }))))
  return app === null ? null : <McpAppFrame threadId={threadId} callId={callId} app={app} working={working} />
}

/**
 * An MCP App in a sandboxed frame: no same-origin access, a CSP that allows only the origins the server declared, and
 * the MCP Apps protocol over `postMessage`. The app reaches only its own server, through the host.
 */
function McpAppFrame({
  threadId,
  callId,
  app,
  working,
}: {
  readonly threadId: ThreadId
  readonly callId: string
  readonly app: McpApp
  readonly working: boolean
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  const callTool = useAtomSet(viewCommand.callTool, { mode: 'promiseExit' })
  const readResource = useAtomSet(viewCommand.readResource, { mode: 'promiseExit' })
  const send = useAtomSet(viewCommand.send, { mode: 'promiseExit' })
  const srcDoc = useMemo(() => withPolicy(app), [app])
  const latest = useRef({ working })
  latest.current = { working }

  useEffect(() => {
    const target = frame.current
    if (target === null) return
    const post = (message: Readonly<Record<string, unknown>>) =>
      target.contentWindow?.postMessage({ jsonrpc: '2.0', ...message }, '*')
    const reply = (id: string | number, result: unknown) => post({ id, result })
    const fail = (id: string | number, message: string) => post({ id, error: { code: -32000, message } })
    const notify = (method: string, params: unknown) => post({ method, params })

    async function onRequest(id: string | number, method: string, params: unknown) {
      switch (method) {
        case 'ui/initialize':
          return reply(id, {
            protocolVersion: Option.getOrNull(decodeVersion(params))?.protocolVersion ?? PROTOCOL_VERSION,
            hostInfo: { name: 'pier', version: '1' },
            hostCapabilities: { openLinks: {}, serverTools: {}, serverResources: {}, logging: {} },
            hostContext: {
              theme: 'light',
              displayMode: 'inline',
              availableDisplayModes: ['inline'],
              locale: navigator.language,
              platform: 'desktop',
              containerDimensions: { maxHeight: MAX_HEIGHT },
              toolInfo: { tool: { name: app.tool } },
            },
          })
        case 'ping':
          return reply(id, {})
        case 'tools/call': {
          const call = Option.getOrNull(decodeToolCall(params))
          if (call === null) return fail(id, 'tools/call needs a tool name')
          const exit = await callTool({
            payload: { threadId, callId, name: call.name, arguments: JSON.stringify(call.arguments ?? {}) },
          })
          return Exit.isSuccess(exit) ? reply(id, json(exit.value)) : fail(id, describeViewFailure(exit.cause))
        }
        case 'resources/read': {
          const read = Option.getOrNull(decodeRead(params))
          if (read === null) return fail(id, 'resources/read needs a uri')
          const exit = await readResource({ payload: { threadId, callId, uri: read.uri } })
          return Exit.isSuccess(exit) ? reply(id, json(exit.value)) : fail(id, describeViewFailure(exit.cause))
        }
        case 'ui/open-link': {
          const link = Option.getOrNull(decodeLink(params))
          if (link === null || !/^https?:\/\//.test(link.url)) return fail(id, 'Only http and https links open.')
          window.open(link.url, '_blank', 'noopener,noreferrer')
          return reply(id, {})
        }
        case 'ui/message': {
          const text = Option.getOrNull(decodeMessage(params))
            ?.content.flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : []))
            .join('\n')
          if (text === undefined || text === '') return fail(id, 'ui/message needs text')
          const exit = await send({
            payload: { threadId, text, attachments: [], delivery: latest.current.working ? 'followUp' : 'prompt' },
          })
          return Exit.isSuccess(exit) ? reply(id, {}) : fail(id, 'pier could not send the message.')
        }
        case 'ui/update-model-context':
          return reply(id, {})
        case 'ui/request-display-mode':
          return reply(id, { mode: 'inline' })
        default:
          return post({ id, error: { code: -32601, message: `pier does not answer ${method}` } })
      }
    }

    function onNotification(method: string, params: unknown) {
      if (method === 'ui/notifications/initialized') {
        notify('ui/notifications/tool-input', { arguments: json(app.input) })
        notify('ui/notifications/tool-result', json(app.result))
      }
      if (method === 'ui/notifications/size-changed') {
        const size = Option.getOrNull(decodeSize(params))
        if (size?.height !== undefined) setHeight(Math.min(MAX_HEIGHT, Math.max(40, Math.ceil(size.height))))
      }
    }

    function onMessage(event: MessageEvent) {
      if (event.source !== target?.contentWindow) return
      const message = Option.getOrNull(decodeRpc(event.data))
      if (message === null || message.method === undefined) return
      if (message.id === undefined) onNotification(message.method, message.params)
      else void onRequest(message.id, message.method, message.params)
    }

    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      notify('ui/resource-teardown', {})
    }
  }, [app, callId, threadId, callTool, readResource, send])

  return (
    <section className="pd-card pier-mcp-app pd-up" aria-label={`${app.server} app`}>
      <div className="pier-mcp-app-head">
        <Icon name="mcp" size="sm" />
        <span>
          {app.server} · {app.tool}
        </span>
      </div>
      <iframe
        ref={frame}
        title={`${app.server} · ${app.tool}`}
        sandbox="allow-scripts allow-forms"
        srcDoc={srcDoc}
        style={height === null ? undefined : { height }}
      />
    </section>
  )
}

/** The app's HTML with a CSP that lets it load and connect only where its server said it would. */
export function withPolicy(app: Pick<McpApp, 'html' | 'connectDomains' | 'resourceDomains'>): string {
  const resources = app.resourceDomains.map(sanitizeSource).join(' ')
  const connect = app.connectDomains.map(sanitizeSource).join(' ')
  const policy = [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`,
    `style-src 'unsafe-inline' ${resources}`,
    `img-src data: blob: ${resources}`,
    `font-src data: ${resources}`,
    `media-src data: blob: ${resources}`,
    `connect-src ${connect === '' ? "'none'" : connect}`,
    "frame-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
  ]
    .map((directive) => directive.trim())
    .join('; ')
  // First in the document, so the policy holds before any of the app's own markup runs.
  return `<!doctype html><meta http-equiv="Content-Security-Policy" content="${policy}">${app.html.replace(/^\s*<!doctype[^>]*>/i, '')}`
}

/** An origin as a CSP source; anything that could close the attribute or add a directive is dropped. */
function sanitizeSource(source: string): string {
  return /^[a-z][a-z0-9+.-]*:\/\/[^\s;,'"<>]+$/i.test(source) ? source : ''
}

const PROTOCOL_VERSION = '2026-01-26'
const MAX_HEIGHT = 720

const decodeRpc = Schema.decodeUnknownOption(
  Schema.Struct({
    jsonrpc: Schema.Literal('2.0'),
    id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number])),
    method: Schema.optionalKey(Schema.String),
    params: Schema.optionalKey(Schema.Unknown),
  }),
)
const decodeVersion = Schema.decodeUnknownOption(Schema.Struct({ protocolVersion: Schema.String }))
const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))

function json(text: string): unknown {
  return Option.getOrNull(decodeJson(text))
}
const decodeToolCall = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    arguments: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
  }),
)
const decodeRead = Schema.decodeUnknownOption(Schema.Struct({ uri: Schema.String }))
const decodeLink = Schema.decodeUnknownOption(Schema.Struct({ url: Schema.String }))
const decodeMessage = Schema.decodeUnknownOption(
  Schema.Struct({
    content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
  }),
)
const decodeSize = Schema.decodeUnknownOption(Schema.Struct({ height: Schema.optionalKey(Schema.Number) }))
