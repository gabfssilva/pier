import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'

/** A package or plugin could not be read, installed, changed or removed; `message` says why, often in pi's or git's words. */
export class PackagesError extends Schema.TaggedError<PackagesError>()('PackagesError', {
  message: Schema.String,
}) {}

/** The resource types of a pi package, named as pi's settings name them. */
export const ResourceKind = Schema.Literals(['extensions', 'skills', 'prompts', 'themes'])
export type ResourceKind = typeof ResourceKind.Type

export const PackageResource = Schema.Struct({
  kind: ResourceKind,
  /** The path relative to the package root, which is what `pi config` writes into a package's filters. */
  path: Schema.String,
  /** The skill's or prompt's name, or the extension's or theme's file. */
  name: Schema.String,
  enabled: Schema.Boolean,
})
export type PackageResource = typeof PackageResource.Type

/**
 * `works`: installed, with at least one resource loading. `off`: installed with every resource turned off. `missing`: in
 * pi's settings but not on disk; pi installs it when it next starts.
 */
export const PackageStatus = Schema.Literals(['works', 'off', 'missing'])
export type PackageStatus = typeof PackageStatus.Type

/** Claude Code's marketplaces or Copilot CLI's. */
export const MarketplaceKind = Schema.Literals(['claude', 'copilot'])
export type MarketplaceKind = typeof MarketplaceKind.Type

export const PluginRef = Schema.Struct({
  kind: MarketplaceKind,
  marketplace: Schema.String,
  plugin: Schema.String,
})
export type PluginRef = typeof PluginRef.Type

/** A package in pi's user settings. */
export const InstalledPackage = Schema.Struct({
  /** The source as pi's settings hold it, which `pi remove` and `pi update` take. */
  source: Schema.String,
  name: Schema.String,
  version: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  status: PackageStatus,
  resources: Schema.Array(PackageResource),
  /** The marketplace plugin pier converted into this package. */
  plugin: Schema.NullOr(PluginRef),
})
export type InstalledPackage = typeof InstalledPackage.Type

/** An npm package with the `pi-package` keyword. */
export const GalleryPackage = Schema.Struct({
  name: Schema.String,
  version: Schema.String,
  description: Schema.NullOr(Schema.String),
  /** `npm:<name>`, the source `pi install` takes. */
  source: Schema.String,
  installed: Schema.Boolean,
})
export type GalleryPackage = typeof GalleryPackage.Type

export const Marketplace = Schema.Struct({
  kind: MarketplaceKind,
  name: Schema.String,
  /** `owner/repo` on GitHub, a git URL or a folder. */
  source: Schema.String,
  plugins: Schema.Number,
  /** pier added it, so pier can remove it; the others belong to Claude Code or Copilot CLI. */
  removable: Schema.Boolean,
  /** Why its plugins could not be listed, such as a failed clone. */
  error: Schema.NullOr(Schema.String),
})
export type Marketplace = typeof Marketplace.Type

export const MarketplacePlugin = Schema.Struct({
  ref: PluginRef,
  version: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  installed: Schema.Boolean,
  /** Why pier cannot import it, such as a source that runs a command; null when it can. */
  blocked: Schema.NullOr(Schema.String),
})
export type MarketplacePlugin = typeof MarketplacePlugin.Type

export const MarketplaceListing = Schema.Struct({
  marketplaces: Schema.Array(Marketplace),
  plugins: Schema.Array(MarketplacePlugin),
  /** A marketplace is still being fetched; more plugins may follow. */
  loading: Schema.Boolean,
})
export type MarketplaceListing = typeof MarketplaceListing.Type

export const PluginServer = Schema.Struct({
  name: Schema.String,
  /** The command line or URL the server runs at. */
  transport: Schema.String,
})
export type PluginServer = typeof PluginServer.Type

/** What a plugin holds; each part becomes a pi resource, except hooks and Copilot extensions. */
export const PluginPreview = Schema.Struct({
  version: Schema.NullOr(Schema.String),
  description: Schema.NullOr(Schema.String),
  skills: Schema.Number,
  commands: Schema.Number,
  agents: Schema.Number,
  hooks: Schema.Number,
  /** Copilot CLI extensions, which run on Copilot's own extension API. */
  extensions: Schema.Number,
  mcpServers: Schema.Array(PluginServer),
  /** The servers the installed package added to `mcp.json`, once it is installed. */
  added: Schema.Array(Schema.String),
})
export type PluginPreview = typeof PluginPreview.Type

/** The parts an import writes, in the order it writes them. */
export const ImportPart = Schema.Literals(['skills', 'commands', 'agents', 'mcpServers'])
export type ImportPart = typeof ImportPart.Type

export const ImportStep = Schema.Struct({
  part: ImportPart,
  state: Schema.Literals(['working', 'done']),
})
export type ImportStep = typeof ImportStep.Type

/** Settings · Packages: pi packages and the marketplaces (Extensions board). */
export class PackagesRpcs extends RpcGroup.make(
  Rpc.make('WatchPackages', { success: Schema.Array(InstalledPackage), error: PackagesError, stream: true }),
  Rpc.make('SearchGallery', {
    payload: { query: Schema.String },
    success: Schema.Array(GalleryPackage),
    error: PackagesError,
  }),
  /** `pi install <source>`: npm, git, a URL or a local path. */
  Rpc.make('InstallPackage', { payload: { source: Schema.String }, error: PackagesError }),
  /** Removes the package, and the MCP servers an imported plugin added. */
  Rpc.make('RemovePackage', { payload: { source: Schema.String }, error: PackagesError }),
  /** Updates one package; returns what changed, in pi's words. */
  Rpc.make('UpdatePackage', { payload: { source: Schema.String }, success: Schema.String, error: PackagesError }),
  Rpc.make('SetResourceEnabled', {
    payload: { source: Schema.String, kind: ResourceKind, path: Schema.String, enabled: Schema.Boolean },
    error: PackagesError,
  }),
  Rpc.make('WatchMarketplace', {
    payload: { kind: MarketplaceKind },
    success: MarketplaceListing,
    error: PackagesError,
    stream: true,
  }),
  /** Adds a marketplace: `owner/repo` on GitHub, a git URL or a local folder. */
  Rpc.make('AddMarketplace', { payload: { kind: MarketplaceKind, source: Schema.String }, error: PackagesError }),
  Rpc.make('RemoveMarketplace', { payload: { kind: MarketplaceKind, name: Schema.String }, error: PackagesError }),
  Rpc.make('PreviewPlugin', { payload: { ref: PluginRef }, success: PluginPreview, error: PackagesError }),
  /** Converts the plugin into a pi package and installs it; `servers` are the MCP servers the user approved. */
  Rpc.make('ImportPlugin', {
    payload: { ref: PluginRef, servers: Schema.Array(Schema.String) },
    success: ImportStep,
    error: PackagesError,
    stream: true,
  }),
) {}
