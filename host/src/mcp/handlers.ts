import { McpRpcs } from '@pier/protocol'
import { Effect, Layer, Stream } from 'effect'
import { Registry } from '../workflows/Registry.ts'
import { Bridge } from './Bridge.ts'
import { McpConfig } from './McpConfig.ts'
import { McpServers } from './McpServers.ts'

/** Every RPC of `McpRpcs`. */
export const McpHandlers = McpRpcs.toLayer(
  Effect.gen(function* () {
    const servers = yield* McpServers
    const bridge = yield* Bridge
    return McpRpcs.of({
      WatchMcp: () =>
        Stream.zipLatest(servers.view, bridge.view).pipe(
          Stream.map(([view, pier]) => ({ ...view, bridge: pier.bridge, calls: pier.calls })),
        ),
      SaveServer: ({ previous, server }) => servers.save(previous, server),
      RemoveServer: ({ name }) => servers.remove(name),
      SetServerExposure: ({ name, exposure }) => servers.setExposure(name, exposure),
      SetToolExposure: ({ server, tool, exposure }) => servers.setToolExposure(server, tool, exposure),
      CheckServers: () => servers.check,
      SignInServer: ({ name }) => servers.signIn(name),
    })
  }),
).pipe(
  Layer.provide(Layer.mergeAll(McpServers.layer, Bridge.layer)),
  // The same layers the packages and workflows handlers provide, so the host builds each once.
  Layer.provide(McpConfig.layer),
  Layer.provide(Registry.layer),
)
