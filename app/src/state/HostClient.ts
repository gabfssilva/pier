import { HostRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { AtomRpc } from 'effect/reactivity'
import { RpcClient, RpcSerialization } from 'effect/rpc'
import { Socket } from 'effect/socket'
import { connection, rpcUrl } from './connection.ts'

/** The typed client of the host's RPC API, shared by every screen through atoms. */
export class HostClient extends AtomRpc.Service<HostClient>()('pier/HostClient', {
  group: HostRpcs,
  protocol: RpcClient.layerProtocolSocket({ retryTransientErrors: true }).pipe(
    Layer.provide(
      Socket.layerWebSocket(
        connection === null ? Effect.die(new Error('No host is configured')) : Effect.succeed(rpcUrl(connection)),
      ),
    ),
    Layer.provide(Socket.layerWebSocketConstructorGlobal),
    Layer.provide(RpcSerialization.layerJson),
  ),
}) {}
