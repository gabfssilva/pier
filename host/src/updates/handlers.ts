import { UpdatesRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { Updates } from './Updates.ts'

/** Every RPC of `UpdatesRpcs`. */
export const UpdatesHandlers = UpdatesRpcs.toLayer(
  Effect.gen(function* () {
    const updates = yield* Updates
    return UpdatesRpcs.of({
      WatchUpdates: () => updates.watch,
      CheckUpdates: () => updates.check,
      UpdatePi: () => updates.updatePi,
      UpdatePier: () => updates.updatePier,
      SetUpdateOptions: ({ options }) => updates.setOptions(options),
      SeeUpdates: () => updates.see,
    })
  }),
).pipe(Layer.provide(Updates.layer))
