import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

/** `mcp.json` could not be read or written, or pi could not check or sign in to a server; `message` says why. */
export class McpError extends Schema.TaggedError<McpError>()('McpError', {
  message: Schema.String,
}) {}

/** How pi offers a server's tools to the model: as tools of their own, inside codemode, or found by search first. */
export const McpExposure = Schema.Literals(['direct', 'codemode', 'deferred'])
export type McpExposure = typeof McpExposure.Type

/** A tool's own exposure; `hidden` keeps it from the model. */
export const ToolExposure = Schema.Literals(['direct', 'codemode', 'deferred', 'hidden'])
export type ToolExposure = typeof ToolExposure.Type

export const NamedValue = Schema.Struct({ name: Schema.String, value: Schema.String })
export type NamedValue = typeof NamedValue.Type

export const McpTransport = Schema.TaggedUnion({
  Stdio: {
    command: Schema.String,
    args: Schema.Array(Schema.String),
    env: Schema.Array(NamedValue),
    cwd: Schema.NullOr(Schema.String),
  },
  Http: { url: Schema.String, headers: Schema.Array(NamedValue) },
})
export type McpTransport = typeof McpTransport.Type

/** A server as the Add server and Edit forms write it. */
export const ServerInput = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]+$/)),
  transport: McpTransport,
  description: Schema.NullOr(Schema.String),
  exposure: McpExposure,
})
export type ServerInput = typeof ServerInput.Type

/** pi's connection states, as `pi mcp list` reports them. */
export const ServerState = Schema.Literals([
  'connecting',
  'connected',
  'needs-auth',
  'failed',
  'disconnected',
  'closed',
  'disabled',
])
export type ServerState = typeof ServerState.Type

export const McpTool = Schema.Struct({ name: Schema.String, exposure: ToolExposure })
export type McpTool = typeof McpTool.Type

/** What pi found when it last connected to the server. */
export const ServerCheck = Schema.Struct({
  state: ServerState,
  tools: Schema.Array(McpTool),
  error: Schema.NullOr(Schema.String),
})
export type ServerCheck = typeof ServerCheck.Type

export const McpServer = Schema.Struct({
  name: Schema.String,
  transport: McpTransport,
  description: Schema.NullOr(Schema.String),
  enabled: Schema.Boolean,
  exposure: McpExposure,
  /** Null until pi has connected to the server. */
  check: Schema.NullOr(ServerCheck),
})
export type McpServer = typeof McpServer.Type

/** A group of the pier server's tools, such as `agent` with `agent.spawn`, `agent.wait` and `agent.steer`. */
export const BridgeTool = Schema.Struct({
  name: Schema.String,
  description: Schema.String,
  exposure: Schema.Literals(['direct', 'codemode']),
  /** The tools of the group that ask the user before they run. */
  asks: Schema.Array(Schema.String),
})
export type BridgeTool = typeof BridgeTool.Type

export const Bridge = Schema.Struct({
  /** Where pi reaches the pier server; null until it listens. */
  url: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  tools: Schema.Array(BridgeTool),
})
export type Bridge = typeof Bridge.Type

export const BridgeCall = Schema.Struct({
  id: Schema.String,
  /** The title of the thread whose pi made the call. */
  thread: Schema.String,
  tool: Schema.String,
  /** Null while the call waits or runs. */
  ms: Schema.NullOr(Schema.Number),
  state: Schema.Literals(['waiting', 'running', 'done', 'failed']),
  result: Schema.String,
})
export type BridgeCall = typeof BridgeCall.Type

export const McpView = Schema.Struct({
  bridge: Bridge,
  servers: Schema.Array(McpServer),
  /** pi is connecting to the servers to read their state and tools. */
  checking: Schema.Boolean,
  /** Newest first. */
  calls: Schema.Array(BridgeCall),
})
export type McpView = typeof McpView.Type

/** Settings · MCP: the MCP servers pi uses and the pier server (Bridge board). */
export class McpRpcs extends RpcGroup.make(
  Rpc.make('WatchMcp', { success: McpView, error: McpError, stream: true }),
  /** Adds a server, or replaces the one named `previous`. */
  Rpc.make('SaveServer', {
    payload: { previous: Schema.NullOr(Schema.String), server: ServerInput },
    error: McpError,
  }),
  Rpc.make('RemoveServer', { payload: { name: Schema.String }, error: McpError }),
  Rpc.make('SetServerExposure', { payload: { name: Schema.String, exposure: McpExposure }, error: McpError }),
  Rpc.make('SetToolExposure', {
    payload: { server: Schema.String, tool: Schema.String, exposure: ToolExposure },
    error: McpError,
  }),
  /** Connects to every server again to refresh their state and tools. */
  Rpc.make('CheckServers', { error: McpError }),
  /** Opens Terminal with `pi mcp login <server>` for a server that needs OAuth. */
  Rpc.make('SignInServer', { payload: { name: Schema.String }, error: McpError }),
) {}
