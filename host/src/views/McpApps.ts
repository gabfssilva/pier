import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import type { CallToolResult, ReadResourceResult, Tool } from '@earendil-works/pi-mcp'
import { McpClient, StdioTransport, StreamableHttpTransport } from '@earendil-works/pi-mcp'
import type { McpApp, McpTransport, NamedValue, ThreadId } from '@pier/protocol'
import { ViewsError } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Ref, Schema } from 'effect'
import { HostPaths } from '../HostPaths.ts'
import { parseMcpFile, type RawServer, transportOf } from '../mcp/config.ts'
import { Projects } from '../Projects.ts'
import { Sessions } from '../Sessions.ts'

/**
 * MCP Apps: the UI an MCP server attaches to a tool (`_meta.ui.resourceUri`), which pi leaves out. pier reaches the
 * server itself, with the configuration pi uses, to read the UI resource and to answer the calls the app makes back to
 * its server. Connections open on first use and stay open while the host runs.
 */
export class McpApps extends Context.Service<
  McpApps,
  {
    get(threadId: ThreadId, callId: string): Effect.Effect<McpApp | null, ViewsError>
    callTool(threadId: ThreadId, callId: string, name: string, args: string): Effect.Effect<string, ViewsError>
    readResource(threadId: ThreadId, callId: string, uri: string): Effect.Effect<string, ViewsError>
  }
>()('pier/McpApps') {
  static readonly layer = Layer.effect(
    McpApps,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const sessions = yield* Sessions
      const projects = yield* Projects
      const clients = yield* Ref.make<ReadonlyMap<string, Promise<McpClient>>>(new Map())
      yield* Effect.addFinalizer(() =>
        Ref.get(clients).pipe(
          Effect.flatMap((map) =>
            Effect.promise(() =>
              Promise.allSettled([...map.values()].map((client) => client.then((open) => open.close()))),
            ),
          ),
        ),
      )

      const failure = (message: string) => new ViewsError({ message })

      /** The call as the session recorded it: the server and tool pi called, the arguments and what came back. */
      const callOf = Effect.fnUntraced(function* (threadId: ThreadId, callId: string) {
        const info = yield* sessions.find(threadId).pipe(Effect.mapError(() => failure('The thread is gone.')))
        const text = yield* fs
          .readFileString(info.path)
          .pipe(Effect.mapError((cause) => failure(`Could not read the thread: ${cause.message}`)))
        const found = findCall(text, callId)
        if (found === null) return yield* failure('The thread has no such call.')
        return { ...found, cwd: info.cwd }
      })

      /** Servers from pi's `mcp.json`, then the project's own, which pi reads only in trusted projects. */
      const serverNamed = Effect.fnUntraced(function* (cwd: string, name: string) {
        const project = path.join(cwd, '.pi', 'mcp.json')
        const global = path.join(paths.agentDir, 'mcp.json')
        const files = (yield* projects.trustOf(cwd)) === 'trusted' ? [project, global] : [global]
        const found = yield* Effect.forEach(files, (file) =>
          fs.readFileString(file).pipe(
            Effect.option,
            Effect.map((text) =>
              Option.flatMap(text, parseMcpFile).pipe(
                Option.flatMap((parsed) => Option.fromNullishOr(parsed.servers[name])),
              ),
            ),
          ),
        )
        const server = found.find(Option.isSome)
        if (server === undefined) return yield* failure(`pi has no MCP server named ${name}.`)
        return server.value
      })

      const clientOf = Effect.fnUntraced(function* (cwd: string, name: string) {
        const server = yield* serverNamed(cwd, name)
        const key = `${cwd}\0${name}\0${JSON.stringify(server)}`
        const existing = (yield* Ref.get(clients)).get(key)
        const pending =
          existing ??
          (yield* Ref.modify(clients, (map) => {
            const again = map.get(key)
            if (again !== undefined) return [again, map]
            const opened = connect(name, server, cwd)
            // A failed connection is tried again on the next request.
            opened.catch(() => undefined)
            return [opened, new Map([...map, [key, opened]])]
          }))
        return yield* Effect.tryPromise({
          try: () => pending,
          catch: (cause) => failure(`pier could not reach ${name}: ${messageOf(cause)}`),
        }).pipe(
          Effect.tapError(() => Ref.update(clients, (map) => new Map([...map].filter(([other]) => other !== key)))),
        )
      })

      const request = <A>(name: string, run: (signal: AbortSignal) => Promise<A>) =>
        Effect.tryPromise({
          try: run,
          catch: (cause) => failure(`${name} answered with an error: ${messageOf(cause)}`),
        })

      const get = Effect.fn('McpApps.get')(function* (threadId: ThreadId, callId: string) {
        const call = yield* callOf(threadId, callId)
        if (call.server === null || call.result === null) return null
        const client = yield* clientOf(call.cwd, call.server)
        const tools = yield* request(call.server, (signal) => client.listTools({ signal }))
        const uri = uiOf(tools.find((tool) => tool.name === call.tool))
        if (uri === null) return null
        const read = yield* request(call.server, (signal) => client.readResource(uri, { signal }))
        const resource = htmlOf(read)
        if (resource === null) return yield* failure(`${call.server} has no HTML at ${uri}.`)
        return {
          server: call.server,
          tool: call.tool,
          html: resource.html,
          connectDomains: resource.connectDomains,
          resourceDomains: resource.resourceDomains,
          input: JSON.stringify(call.input),
          result: JSON.stringify(call.result),
        } satisfies McpApp
      })

      const callTool = Effect.fn('McpApps.callTool')(function* (
        threadId: ThreadId,
        callId: string,
        name: string,
        args: string,
      ) {
        const call = yield* callOf(threadId, callId)
        if (call.server === null) return yield* failure('The call did not go to an MCP server.')
        const input = Option.getOrNull(decodeArguments(args))
        if (input === null) return yield* failure('The arguments are not a JSON object.')
        const client = yield* clientOf(call.cwd, call.server)
        const result: CallToolResult = yield* request(call.server, (signal) => client.callTool(name, input, { signal }))
        return JSON.stringify(result)
      })

      const readResource = Effect.fn('McpApps.readResource')(function* (
        threadId: ThreadId,
        callId: string,
        uri: string,
      ) {
        const call = yield* callOf(threadId, callId)
        if (call.server === null) return yield* failure('The call did not go to an MCP server.')
        const client = yield* clientOf(call.cwd, call.server)
        const result: ReadResourceResult = yield* request(call.server, (signal) => client.readResource(uri, { signal }))
        return JSON.stringify(result)
      })

      return McpApps.of({ get, callTool, readResource })
    }),
  )
}

type FoundCall = {
  /** Null when the call went to no MCP server, as pi records it on the result. */
  readonly server: string | null
  readonly tool: string
  readonly input: Readonly<Record<string, unknown>>
  /** The result in the shape of an MCP `CallToolResult`; null while the call runs. */
  readonly result: { readonly content: readonly unknown[]; readonly isError: boolean } | null
}

/** Finds a tool call and its result in the lines of a session file. */
export function findCall(text: string, callId: string): FoundCall | null {
  const messages = text
    .split('\n')
    .filter((line) => line.includes(callId))
    .flatMap((line) => Option.toArray(decodeEntry(line)))
    .map((entry) => entry.message)
  const call = messages
    .flatMap((message) => (message.role === 'assistant' ? message.content : []))
    .flatMap((block) => Option.toArray(decodeToolCall(block)))
    .find((block) => block.id === callId)
  if (call === undefined) return null
  const result = messages.find((message) => message.role === 'toolResult' && message.toolCallId === callId)
  if (result === undefined || result.role !== 'toolResult') {
    return { server: null, tool: call.name, input: call.arguments, result: null }
  }
  const details = Option.getOrNull(decodeDetails(result.details))
  return {
    server: details?.server ?? null,
    tool: details?.tool ?? call.name,
    input: call.arguments,
    result: { content: result.content, isError: result.isError },
  }
}

/** The `ui://` resource a tool's `_meta` names, in the current shape or the earlier flat key. */
export function uiOf(tool: Tool | undefined): string | null {
  const meta = Option.getOrNull(decodeToolMeta(tool?._meta))
  if (meta === null) return null
  return meta.ui?.resourceUri ?? meta['ui/resourceUri'] ?? null
}

/** The HTML of a UI resource and the origins its `_meta.ui.csp` allows. */
export function htmlOf(read: ReadResourceResult): {
  readonly html: string
  readonly connectDomains: readonly string[]
  readonly resourceDomains: readonly string[]
} | null {
  for (const content of read.contents) {
    const meta = Option.getOrNull(decodeResourceMeta(content._meta))
    const csp = meta?.ui?.csp
    const html = 'text' in content ? content.text : Buffer.from(content.blob, 'base64').toString('utf8')
    if (content.mimeType !== undefined && !content.mimeType.startsWith('text/html')) continue
    return { html, connectDomains: csp?.connectDomains ?? [], resourceDomains: csp?.resourceDomains ?? [] }
  }
  return null
}

async function connect(name: string, server: RawServer, cwd: string): Promise<McpClient> {
  const transport = transportOf(server)
  const client = new McpClient({
    name: 'pier',
    version: '1',
    capabilities: { extensions: { [UI_EXTENSION]: { mimeTypes: [UI_MIME_TYPE] } } },
  })
  await client.connect(open(name, transport, cwd))
  return client
}

function open(name: string, transport: McpTransport, cwd: string): StdioTransport | StreamableHttpTransport {
  switch (transport._tag) {
    case 'Http':
      return new StreamableHttpTransport({ url: transport.url, headers: resolved(name, transport.headers) })
    case 'Stdio':
      return new StdioTransport({
        command: expandHome(transport.command),
        args: transport.args.map(expandHome),
        cwd: transport.cwd === null ? cwd : expandHome(transport.cwd),
        env: resolved(name, transport.env),
        stderr: 'pipe',
      })
  }
}

/** Header and environment values the way pi reads them: `!command` runs, `$NAME` and `${NAME}` come from the environment. */
function resolved(server: string, values: readonly NamedValue[]): Record<string, string> {
  return Object.fromEntries(
    values.map(({ name, value }) => {
      const resolvedValue = value.startsWith('!') ? commandValue(value.slice(1)) : templateValue(value)
      if (resolvedValue === null) throw new Error(`${server}: ${name} has no value in this environment`)
      return [name, resolvedValue]
    }),
  )
}

function commandValue(command: string): string | null {
  const output = spawnSync(process.env.SHELL ?? '/bin/sh', ['-c', command], { encoding: 'utf8', timeout: 10_000 })
  return output.status === 0 ? output.stdout.trim() : null
}

function templateValue(value: string): string | null {
  let missing = false
  const text = value.replace(/\$\{([A-Za-z_][A-Za-z0-9_]*)\}|\$([A-Za-z_][A-Za-z0-9_]*)/g, (_match, braced, bare) => {
    const found = process.env[braced ?? bare]
    if (found === undefined || found === '') missing = true
    return found ?? ''
  })
  return missing ? null : text
}

function expandHome(value: string): string {
  if (value === '~') return homedir()
  return value.startsWith('~/') ? `${homedir()}${value.slice(1)}` : value
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

const UI_EXTENSION = 'io.modelcontextprotocol/ui'
const UI_MIME_TYPE = 'text/html;profile=mcp-app'

const decodeEntry = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      type: Schema.Literal('message'),
      message: Schema.Union([
        Schema.Struct({ role: Schema.Literal('assistant'), content: Schema.Array(Schema.Unknown) }),
        Schema.Struct({
          role: Schema.Literal('toolResult'),
          toolCallId: Schema.String,
          content: Schema.Array(Schema.Unknown),
          details: Schema.optionalKey(Schema.Unknown),
          isError: Schema.Boolean,
        }),
      ]),
    }),
  ),
)
const decodeToolCall = Schema.decodeUnknownOption(
  Schema.Struct({
    type: Schema.Literal('toolCall'),
    id: Schema.String,
    name: Schema.String,
    arguments: Schema.Record(Schema.String, Schema.Unknown),
  }),
)
const decodeDetails = Schema.decodeUnknownOption(Schema.Struct({ server: Schema.String, tool: Schema.String }))
const decodeArguments = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const decodeToolMeta = Schema.decodeUnknownOption(
  Schema.Struct({
    ui: Schema.optionalKey(Schema.Struct({ resourceUri: Schema.optionalKey(Schema.String) })),
    'ui/resourceUri': Schema.optionalKey(Schema.String),
  }),
)
const Domains = Schema.optionalKey(Schema.Array(Schema.String))
const decodeResourceMeta = Schema.decodeUnknownOption(
  Schema.Struct({
    ui: Schema.optionalKey(
      Schema.Struct({
        csp: Schema.optionalKey(Schema.Struct({ connectDomains: Domains, resourceDomains: Domains })),
      }),
    ),
  }),
)
