import type { PackageSource } from '@earendil-works/pi-coding-agent'
import type { PackageResource, PackageStatus, ResourceKind } from '@pier/protocol'

/**
 * pi's package list with one resource of `source` turned on or off, the way `pi config` writes it: the resource's
 * path, relative to the package root, replaces any filter on that path as `+path` or `-path`. Null when `source` is not
 * in the list.
 */
export function withResource(
  packages: readonly PackageSource[],
  source: string,
  kind: ResourceKind,
  path: string,
  enabled: boolean,
): readonly PackageSource[] | null {
  const index = packages.findIndex((entry) => sourceOf(entry) === source)
  const entry = packages[index]
  if (entry === undefined) return null
  const current = typeof entry === 'string' ? { source: entry } : entry
  const kept = (current[kind] ?? []).filter((pattern) => stripped(pattern) !== path)
  const changed = { ...current, [kind]: [...kept, `${enabled ? '+' : '-'}${path}`] }
  return packages.map((other, at) => (at === index ? changed : other))
}

export function sourceOf(entry: PackageSource): string {
  return typeof entry === 'string' ? entry : entry.source
}

export function statusOf(installed: boolean, resources: readonly PackageResource[]): PackageStatus {
  if (!installed) return 'missing'
  return resources.length > 0 && resources.every((resource) => !resource.enabled) ? 'off' : 'works'
}

/** What the Installed list calls a resource: a skill by its folder, a prompt by its command, the rest by their file. */
export function resourceName(kind: ResourceKind, path: string): string {
  const parts = path.split('/').filter((part) => part !== '' && part !== '.')
  const file = parts.at(-1) ?? path
  if (kind === 'skills') return file === 'SKILL.md' ? (parts.at(-2) ?? file) : file.replace(/\.md$/, '')
  if (kind === 'prompts') return file.replace(/\.md$/, '')
  if (kind === 'extensions' && /^index\.[cm]?[jt]s$/.test(file)) return parts.at(-2) ?? file
  return file
}

/** The name a source shows before pi has installed it: an npm package without its scope, or a repo or folder name. */
export function nameOfSource(source: string): string {
  const npm = /^npm:(?:@[^/]+\/)?([^@]+)/.exec(source)
  if (npm?.[1] !== undefined) return npm[1]
  const last =
    source
      .replace(/[#@][^/]*$/, '')
      .replace(/\/+$/, '')
      .split(/[/:]/)
      .at(-1) ?? source
  return last.replace(/\.git$/, '')
}

/** A package name without its npm scope, as the Installed list shows it. */
export function unscoped(name: string): string {
  return name.replace(/^@[^/]+\//, '')
}

function stripped(pattern: string): string {
  return /^[!+-]/.test(pattern) ? pattern.slice(1) : pattern
}
