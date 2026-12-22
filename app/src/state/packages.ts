import type { ImportPart, MarketplaceKind, PluginRef } from '@pier/protocol'
import { Effect, Schedule, Stream } from 'effect'
import { Atom } from 'effect/reactivity'
import { HostClient } from './HostClient.ts'

const reconnect = Schedule.spaced('1 second')

/** pi's installed packages, kept current by the host. */
export const installedAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchPackages', undefined)))).pipe(
    Stream.retry(reconnect),
  ),
)

/** The marketplaces of Claude Code or Copilot CLI, and their plugins. */
export const marketplaceAtom = Atom.family((kind: MarketplaceKind) =>
  HostClient.runtime.atom(
    Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchMarketplace', { kind })))).pipe(
      Stream.retry(reconnect),
    ),
  ),
)

/** The pi package gallery's answer to one search. */
export const galleryAtom = Atom.family((query: string) => HostClient.query('SearchGallery', { query }))

/** A plugin's import preview, by `pluginKey`. */
export const previewAtom = Atom.family((key: string) => HostClient.query('PreviewPlugin', { ref: refOfKey(key) }))

export function pluginKey(ref: PluginRef): string {
  return `${ref.kind}\u0000${ref.marketplace}\u0000${ref.plugin}`
}

function refOfKey(key: string): PluginRef {
  const [kind, marketplace = '', plugin = ''] = key.split('\u0000')
  return { kind: kind === 'copilot' ? 'copilot' : 'claude', marketplace, plugin }
}

/** How far an import got: each part pier writes, working or done, in the order it wrote them. */
export type ImportProgress = Readonly<Partial<Record<ImportPart, 'working' | 'done'>>>

const NO_PROGRESS: ImportProgress = {}

/**
 * Imports a plugin with the servers the user approved. Kept alive, so leaving the tab doesn't stop an import that
 * already started.
 */
export const importAtom = Atom.family((key: string) =>
  HostClient.runtime
    .fn((servers: readonly string[]) =>
      Stream.unwrap(
        HostClient.use((client) => Effect.succeed(client('ImportPlugin', { ref: refOfKey(key), servers }))),
      ).pipe(
        Stream.scan(
          (): ImportProgress => NO_PROGRESS,
          (progress, step) => ({
            ...progress,
            [step.part]: step.state,
          }),
        ),
      ),
    )
    .pipe(Atom.keepAlive),
)

export const packagesCommand = {
  install: HostClient.mutation('InstallPackage'),
  remove: HostClient.mutation('RemovePackage'),
  update: HostClient.mutation('UpdatePackage'),
  setResourceEnabled: HostClient.mutation('SetResourceEnabled'),
  addMarketplace: HostClient.mutation('AddMarketplace'),
  removeMarketplace: HostClient.mutation('RemoveMarketplace'),
}

/** Whether what the user typed names a package source `pi install` takes, rather than words to search for. */
export function isPackageSource(text: string): boolean {
  return /^(npm:|git:|git@|https?:\/\/|ssh:\/\/|\.{1,2}\/|\/|~\/)\S+$/.test(text.trim())
}
