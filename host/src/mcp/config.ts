// pi's `mcp.json`, read and written the way both of its readers understand it: pi's built-in MCP support reads
// `exposure` and `toolExposure`, and pi-mcp-adapter, which replaces it when installed, reads `directTools` and
// `excludeTools`. pier writes both, so the page means the same thing whichever one runs the servers.
import type { McpExposure, McpTransport, NamedValue, ServerInput, ToolExposure } from '@pier/protocol'
import { Option, Schema } from 'effect'

export type RawServer = Readonly<Record<string, unknown>>
export type McpFile = {
  readonly doc: Readonly<Record<string, unknown>>
  readonly servers: Readonly<Record<string, RawServer>>
}

export function parseMcpFile(text: string): Option.Option<McpFile> {
  return Option.map(decodeObjectJson(text), (doc) => ({
    doc,
    servers: Object.fromEntries(
      Object.entries(
        Option.getOrElse(decodeObject(doc.mcpServers), (): Readonly<Record<string, unknown>> => ({})),
      ).flatMap(([name, value]) =>
        Option.toArray(Option.map(decodeObject(value), (server) => [name, server] as const)),
      ),
    ),
  }))
}

export const EMPTY_MCP_FILE: McpFile = { doc: {}, servers: {} }

/** The file's text with `servers` in place of its servers; every other key stays as it was. */
export function renderMcpFile(file: McpFile, servers: Readonly<Record<string, RawServer>>): string {
  return `${JSON.stringify({ ...file.doc, mcpServers: servers }, null, 2)}\n`
}

export function transportOf(server: RawServer): McpTransport {
  const url = stringIn(server.url)
  if (url !== null) return { _tag: 'Http', url, headers: pairsIn(server.headers) }
  return {
    _tag: 'Stdio',
    command: stringIn(server.command) ?? '',
    args: stringsIn(server.args),
    env: pairsIn(server.env),
    cwd: stringIn(server.cwd),
  }
}

export function exposureOf(server: RawServer): McpExposure {
  return Option.getOrElse(decodeExposure(server.exposure), () => (server.directTools === true ? 'direct' : 'codemode'))
}

export function toolExposureOf(server: RawServer, tool: string): ToolExposure {
  const own = Option.flatMap(decodeObject(server.toolExposure), (map) => decodeToolExposure(map[tool]))
  if (Option.isSome(own)) return own.value
  if (stringsIn(server.excludeTools).includes(tool)) return 'hidden'
  if (stringsIn(server.directTools).includes(tool)) return 'direct'
  return exposureOf(server)
}

export function descriptionOf(server: RawServer): string | null {
  return stringIn(server.description)
}

export function enabledOf(server: RawServer): boolean {
  return server.enabled !== false
}

export function withExposure(server: RawServer, exposure: McpExposure): RawServer {
  return adapterFields({ ...server, exposure })
}

export function withToolExposure(server: RawServer, tool: string, exposure: ToolExposure): RawServer {
  const current = Option.getOrElse(decodeObject(server.toolExposure), (): Readonly<Record<string, unknown>> => ({}))
  const { [tool]: _previous, ...others } = current
  const toolExposure = exposure === exposureOf(server) ? others : { ...others, [tool]: exposure }
  const excluded = stringsIn(server.excludeTools).filter((name) => name !== tool)
  return adapterFields({
    ...server,
    toolExposure,
    excludeTools: exposure === 'hidden' ? [...excluded, tool] : excluded,
  })
}

/** The server the form describes, keeping what the form does not show of the server it replaces. */
export function fromInput(input: ServerInput, previous: RawServer | null): RawServer {
  const { command: _command, args: _args, env: _env, cwd: _cwd, url: _url, headers: _headers, ...kept } = previous ?? {}
  const transport =
    input.transport._tag === 'Stdio'
      ? {
          command: input.transport.command,
          ...(input.transport.args.length > 0 ? { args: input.transport.args } : {}),
          ...(input.transport.env.length > 0 ? { env: recordOf(input.transport.env) } : {}),
          ...(input.transport.cwd === null ? {} : { cwd: input.transport.cwd }),
        }
      : {
          url: input.transport.url,
          ...(input.transport.headers.length > 0 ? { headers: recordOf(input.transport.headers) } : {}),
        }
  const { description: _description, ...rest } = kept
  return withExposure(
    { ...transport, ...rest, ...(input.description === null ? {} : { description: input.description }) },
    input.exposure,
  )
}

/**
 * Derives pi-mcp-adapter's fields from pi's: a direct server registers all its tools, otherwise only the tools set to
 * direct; hidden tools are excluded. Empty fields are dropped.
 */
function adapterFields(server: RawServer): RawServer {
  const own = Option.getOrElse(decodeObject(server.toolExposure), (): Readonly<Record<string, unknown>> => ({}))
  const direct = Object.keys(own).filter((tool) => own[tool] === 'direct')
  const hidden = [
    ...new Set([...stringsIn(server.excludeTools), ...Object.keys(own).filter((tool) => own[tool] === 'hidden')]),
  ]
  const { directTools: _direct, excludeTools: _excluded, toolExposure: _tools, exposure, ...rest } = server
  return {
    ...rest,
    ...(exposure === 'codemode' || exposure === undefined ? {} : { exposure }),
    ...(Object.keys(own).length > 0 ? { toolExposure: own } : {}),
    ...(exposure === 'direct' ? { directTools: true } : direct.length > 0 ? { directTools: direct } : {}),
    ...(hidden.length > 0 ? { excludeTools: hidden } : {}),
  }
}

function recordOf(pairs: readonly NamedValue[]): Readonly<Record<string, string>> {
  return Object.fromEntries(pairs.map((pair) => [pair.name, pair.value]))
}

function pairsIn(value: unknown): readonly NamedValue[] {
  return Object.entries(Option.getOrElse(decodeStrings(value), () => ({}))).map(([name, text]) => ({
    name,
    value: text,
  }))
}

function stringsIn(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

function stringIn(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

const ObjectSchema = Schema.Record(Schema.String, Schema.Unknown)
const decodeObject = Schema.decodeUnknownOption(ObjectSchema)
const decodeObjectJson = Schema.decodeUnknownOption(Schema.fromJsonString(ObjectSchema))
const decodeStrings = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.String))
const decodeExposure = Schema.decodeUnknownOption(Schema.Literals(['direct', 'codemode', 'deferred']))
const decodeToolExposure = Schema.decodeUnknownOption(Schema.Literals(['direct', 'codemode', 'deferred', 'hidden']))
