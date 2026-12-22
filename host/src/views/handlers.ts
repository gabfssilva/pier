import { ViewsRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { McpApps } from './McpApps.ts'

export const ViewsHandlers = ViewsRpcs.toLayer(
  Effect.gen(function* () {
    const apps = yield* McpApps
    return ViewsRpcs.of({
      GetMcpApp: ({ threadId, callId }) => apps.get(threadId, callId),
      CallMcpAppTool: ({ threadId, callId, name, arguments: args }) => apps.callTool(threadId, callId, name, args),
      ReadMcpAppResource: ({ threadId, callId, uri }) => apps.readResource(threadId, callId, uri),
    })
  }),
).pipe(Layer.provide(McpApps.layer))
