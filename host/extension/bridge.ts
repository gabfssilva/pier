// pi's side of the pier server: its tools, registered as `pier_<group>_<action>`, each a `tools/call` over MCP with a
// token the session mints from the key in `bridge.json`. A tool that asks first comes back with what to ask; the user
// answers in pier's Ask first dialog and the call goes again with the decision.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentToolResult, ExtensionAPI, ExtensionContext } from '@earendil-works/pi-coding-agent'
import type { PermissionDecision } from '@pier/protocol'
import { Option, Schema } from 'effect'
import { Type } from 'typebox'
import type { ApprovalAnswer, ToolName } from '../src/mcp/tools.ts'
import {
  APPROVAL_META,
  ApprovalRequest,
  BRIDGE_FILE,
  BridgeFile,
  CALL_META,
  groupOf,
  inputSchemaOf,
  piToolName,
  TOOLS,
} from '../src/mcp/tools.ts'
import type { PermissionRequest } from '../src/pi/pier.ts'
import { PERMISSION_ENTRY, PERMISSION_OPTIONS, PERMISSION_TITLE, PermissionData } from '../src/pi/pier.ts'

type Connection = { readonly url: string; readonly token: string }

export function registerBridge(pi: ExtensionAPI) {
  const home = process.env.PIER_HOME ?? join(homedir(), '.pier')
  let connection: Promise<Connection> | null = null
  /** Tools the user allowed for the rest of the thread. */
  let grants: ReadonlySet<string> = new Set()

  function connect(ctx: ExtensionContext): Promise<Connection> {
    const attempt = mint(home, ctx.sessionManager.getSessionId(), ctx.cwd)
    connection = attempt
    // A failed attempt is tried again on the next call, when the host may be back.
    attempt.catch(() => {
      if (connection === attempt) connection = null
    })
    return attempt
  }

  async function call(
    ctx: ExtensionContext,
    id: string,
    name: ToolName,
    args: unknown,
    answer: ApprovalAnswer | null,
    signal: AbortSignal | undefined,
    retried = false,
  ): Promise<ToolResponse> {
    const current = await (connection ?? connect(ctx))
    const response = await fetch(current.url, {
      method: 'POST',
      headers: { authorization: `Bearer ${current.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: {
          name,
          arguments: args,
          _meta: { [CALL_META]: id, ...(answer === null ? {} : { [APPROVAL_META]: answer }) },
        },
      }),
      ...(signal === undefined ? {} : { signal }),
    }).catch((error: unknown) => {
      if (signal?.aborted === true) throw new Error('Stopped.')
      throw new Error(`Could not reach pier: ${error instanceof Error ? error.message : String(error)}`)
    })
    // A restarted host forgets the session's token; the session mints a new one once.
    if (response.status === 401 && !retried) {
      await connect(ctx)
      return call(ctx, id, name, args, answer, signal, true)
    }
    const body = Option.getOrNull(decodeResponse(await response.text()))
    if (body === null) throw new Error(`pier answered ${response.status} without a JSON-RPC response.`)
    if (body.error !== undefined) throw new Error(body.error.message)
    if (body.result === undefined) throw new Error('pier answered without a result.')
    return body.result
  }

  async function ask(ctx: ExtensionContext, name: ToolName, subject: string): Promise<boolean> {
    if (grants.has(name)) return true
    const request: PermissionRequest = { title: TITLES[name] ?? `Run ${name}`, subjects: [subject], batch: false }
    const choice = await ctx.ui.select(`${PERMISSION_TITLE} ${JSON.stringify(request)}`, [
      PERMISSION_OPTIONS.once,
      PERMISSION_OPTIONS.thread,
      PERMISSION_OPTIONS.denied,
    ])
    const decision: PermissionDecision =
      choice === PERMISSION_OPTIONS.once ? 'once' : choice === PERMISSION_OPTIONS.thread ? 'thread' : 'denied'
    const key = grantKey(name)
    pi.appendEntry(PERMISSION_ENTRY, {
      decision,
      subjects: [subject],
      ...(decision === 'thread' ? { keys: [key] } : {}),
      at: Date.now(),
    } satisfies PermissionData)
    if (decision === 'thread') grants = new Set([...grants, name])
    return decision !== 'denied'
  }

  pi.on('session_start', (_event, ctx) => {
    grants = new Set(
      ctx.sessionManager
        .getBranch()
        .flatMap((entry) =>
          entry.type === 'custom' && entry.customType === PERMISSION_ENTRY
            ? Option.toArray(decodePermission(entry.data))
            : [],
        )
        .filter((entry) => entry.decision === 'thread')
        .flatMap((entry) => entry.keys ?? [])
        .flatMap((key) => {
          const tool = TOOLS.find((candidate) => grantKey(candidate.name) === key)
          return tool === undefined ? [] : [tool.name]
        }),
    )
    // Each session gets a token of its own, replacing the one its thread had.
    void connect(ctx).catch(() => undefined)
  })

  for (const tool of TOOLS) {
    pi.registerTool({
      name: piToolName(tool.name),
      label: tool.name,
      description: tool.description,
      parameters: Type.Unsafe<Readonly<Record<string, unknown>>>(inputSchemaOf(tool.name)),
      exposure: groupOf(tool)?.exposure ?? 'codemode',
      namespace: NAMESPACE,
      ...(tool.readOnly ? { annotations: { readOnlyHint: true } } : {}),
      async execute(id, params, signal, _onUpdate, ctx): Promise<AgentToolResult<undefined>> {
        const first = await call(ctx, id, tool.name, params, null, signal)
        const approval = Option.getOrNull(decodeApproval(first._meta?.[APPROVAL_META]))
        const result =
          approval === null
            ? first
            : await call(
                ctx,
                id,
                tool.name,
                params,
                {
                  call: approval.call,
                  decision: (await ask(ctx, tool.name, approval.subject)) ? 'approved' : 'denied',
                },
                signal,
              )
        const text = result.content
          .flatMap((block) => (block.type === 'text' && block.text !== undefined ? [block.text] : []))
          .join('\n')
        if (result.isError === true) throw new Error(text)
        return { content: [{ type: 'text', text }], details: undefined }
      },
    })
  }
}

/** Mints the session's token with the key the host wrote to `bridge.json`. */
async function mint(home: string, session: string, cwd: string): Promise<Connection> {
  const file = Option.getOrNull(decodeBridgeFile(readOrEmpty(join(home, BRIDGE_FILE))))
  if (file === null) throw new Error('pier is not running.')
  const response = await fetch(new URL('/session', file.url), {
    method: 'POST',
    headers: { authorization: `Bearer ${file.key}`, 'content-type': 'application/json' },
    body: JSON.stringify({ session, cwd }),
  }).catch(() => null)
  const token = response?.ok === true ? Option.getOrNull(decodeToken(await response.text())) : null
  if (token === null) throw new Error('pier did not open a session for this thread.')
  return { url: file.url, token: token.token }
}

function grantKey(name: ToolName): string {
  return `pier:${name}`
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const NAMESPACE = {
  name: 'mcp__pier',
  aliases: ['pier'],
  description: 'The pier app the user runs pi in: its threads, child threads, triggers and notifications.',
}

const TITLES: Partial<Record<ToolName, string>> = { 'trigger.create': 'Create a trigger' }

const ToolResponse = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String) })),
  isError: Schema.optionalKey(Schema.Boolean),
  _meta: Schema.optionalKey(Schema.Record(Schema.String, Schema.Unknown)),
})
type ToolResponse = typeof ToolResponse.Type

const decodeResponse = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      result: Schema.optionalKey(ToolResponse),
      error: Schema.optionalKey(Schema.Struct({ code: Schema.Number, message: Schema.String })),
    }),
  ),
)
const decodeApproval = Schema.decodeUnknownOption(ApprovalRequest)
const decodeBridgeFile = Schema.decodeUnknownOption(Schema.fromJsonString(BridgeFile))
const decodeToken = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ token: Schema.String })))
const decodePermission = Schema.decodeUnknownOption(PermissionData)
