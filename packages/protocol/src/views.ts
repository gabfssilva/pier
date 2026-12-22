import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { ThreadId } from './model.ts'

export class ViewsError extends Schema.TaggedError<ViewsError>()('ViewsError', { message: Schema.String }) {}

/**
 * The UI an MCP server gives one of its tools (MCP Apps), for a call the thread made. MCP payloads stay JSON text:
 * they belong to the server and the app, and pier passes them through.
 */
export const McpApp = Schema.Struct({
  server: Schema.String,
  tool: Schema.String,
  /** The HTML of the tool's `ui://` resource. */
  html: Schema.String,
  /** Origins the app may fetch from and load scripts, styles, images and fonts from (`_meta.ui.csp`). */
  connectDomains: Schema.Array(Schema.String),
  resourceDomains: Schema.Array(Schema.String),
  /** JSON of the arguments the model called the tool with. */
  input: Schema.String,
  /** JSON of the call's result, an MCP `CallToolResult`. */
  result: Schema.String,
})
export type McpApp = typeof McpApp.Type

const CallRef = { threadId: ThreadId, callId: Schema.String }

/** Generated UI: views the model shows, asks rendered as UI, MCP Apps (GenUI board). */
export class ViewsRpcs extends RpcGroup.make(
  /** The app of a finished MCP tool call; null when the server gives the tool no UI. */
  Rpc.make('GetMcpApp', { payload: CallRef, success: Schema.NullOr(McpApp), error: ViewsError }),
  /** A `tools/call` an MCP App makes, to the server of its own tool; answers the `CallToolResult` as JSON. */
  Rpc.make('CallMcpAppTool', {
    payload: { ...CallRef, name: Schema.String, arguments: Schema.String },
    success: Schema.String,
    error: ViewsError,
  }),
  /** A `resources/read` an MCP App makes, to the server of its own tool; answers the result as JSON. */
  Rpc.make('ReadMcpAppResource', {
    payload: { ...CallRef, uri: Schema.String },
    success: Schema.String,
    error: ViewsError,
  }),
) {}
