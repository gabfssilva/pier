import { RemoteRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { Remotes } from './Remotes.ts'

/** Every RPC of `RemoteRpcs`. */
export const RemoteHandlers = RemoteRpcs.toLayer(
  Effect.gen(function* () {
    const remotes = yield* Remotes
    return RemoteRpcs.of({
      WatchRemotes: () => remotes.watch,
      AddRemote: ({ alias }) => remotes.add(alias),
      RemoveRemote: ({ alias }) => remotes.remove(alias),
    })
  }),
).pipe(Layer.provide(Remotes.layer))
