import { AppsRpcs } from '@pier/protocol'
import { Effect, Layer } from 'effect'
import { Apps } from './Apps.ts'

/** Every RPC of `AppsRpcs`. */
export const AppsHandlers = AppsRpcs.toLayer(
  Effect.gen(function* () {
    const apps = yield* Apps
    return AppsRpcs.of({
      WatchApps: () => apps.board,
      SaveViewAsApp: (saved) => apps.saveView(saved),
      OpenAppInEditor: ({ id }) => apps.openInEditor(id),
      InstallApp: ({ id }) => apps.install(id),
    })
  }),
).pipe(Layer.provide(Apps.layer))
