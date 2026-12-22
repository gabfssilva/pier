import { PackagesRpcs } from '@pier/protocol'
import { Effect, Layer, Option, Stream } from 'effect'
import { McpConfig } from '../mcp/McpConfig.ts'
import { Marketplaces } from './Marketplaces.ts'
import { Packages } from './Packages.ts'

/** Every RPC of `PackagesRpcs`. */
export const PackagesHandlers = PackagesRpcs.toLayer(
  Effect.gen(function* () {
    const packages = yield* Packages
    const marketplaces = yield* Marketplaces
    return PackagesRpcs.of({
      WatchPackages: () => packages.installed,
      SearchGallery: ({ query }) => packages.search(query),
      InstallPackage: ({ source }) => packages.install(source),
      RemovePackage: ({ source }) => packages.remove(source),
      // An imported plugin is updated from its marketplace, which pi does not know about.
      UpdatePackage: ({ source }) =>
        Effect.gen(function* () {
          const installed = Option.getOrElse(yield* Stream.runHead(packages.installed), () => [])
          const plugin = installed.find((item) => item.source === source)?.plugin ?? null
          return plugin === null ? yield* packages.update(source) : yield* marketplaces.reimport(plugin)
        }),
      SetResourceEnabled: ({ source, kind, path, enabled }) => packages.setEnabled(source, kind, path, enabled),
      WatchMarketplace: ({ kind }) => marketplaces.listing(kind),
      AddMarketplace: ({ kind, source }) => marketplaces.add(kind, source),
      RemoveMarketplace: ({ kind, name }) => marketplaces.remove(kind, name),
      PreviewPlugin: ({ ref }) => marketplaces.preview(ref),
      ImportPlugin: ({ ref, servers }) => marketplaces.importPlugin(ref, servers),
    })
  }),
).pipe(Layer.provide(Marketplaces.layer), Layer.provide(Packages.layer), Layer.provide(McpConfig.layer))
