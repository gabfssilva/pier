// What Claude Code and Copilot CLI plugins are made of, and how each part becomes a pi resource. Both read the same
// `marketplace.json` and `plugin.json`; Copilot also serves Agent Plugins 1.0 plugins, whose Copilot-only parts live
// under `com.github.copilot/`.
import { Effect, Option, Schema } from 'effect'

/** Where a marketplace entry's plugin comes from, as pier fetches it. */
export type PluginSource =
  | { readonly _tag: 'Local'; readonly path: string }
  | {
      readonly _tag: 'Git'
      readonly url: string
      readonly ref: string | null
      readonly sha: string | null
      readonly path: string
    }
  | { readonly _tag: 'Blocked'; readonly reason: string }

export type MarketplaceEntry = {
  readonly name: string
  readonly source: PluginSource
  readonly version: string | null
  readonly description: string | null
  /** The parts the entry declares itself, which count with the plugin's own. */
  readonly fields: Readonly<Record<string, unknown>>
}

export type MarketplaceFile = { readonly name: string; readonly plugins: readonly MarketplaceEntry[] }

/** The places each tool looks for a marketplace's manifest, in the order they look. */
export const MARKETPLACE_FILES = [
  '.claude-plugin/marketplace.json',
  '.github/plugin/marketplace.json',
  '.plugin/marketplace.json',
  'marketplace.json',
] as const

export const PLUGIN_FILES = [
  '.claude-plugin/plugin.json',
  '.plugin/plugin.json',
  '.github/plugin/plugin.json',
  'plugin.json',
] as const

const MCP_FILES = ['.mcp.json', '.github/mcp.json'] as const
const HOOK_FILES = [
  'hooks/hooks.json',
  'hooks.json',
  'com.github.copilot/hooks.json',
  'com.github.copilot/hooks/hooks.json',
]

/** Reads a marketplace's manifest; an entry pier cannot read is left out rather than failing the marketplace. */
export function parseMarketplace(text: string): Option.Option<MarketplaceFile> {
  return Option.map(decodeMarketplace(text), (file) => {
    const root = file.metadata?.pluginRoot ?? null
    return {
      name: file.name,
      plugins: file.plugins.flatMap((raw) =>
        Option.toArray(
          Option.map(decodeEntry(raw), (entry) => ({
            name: entry.name,
            source: sourceOf(entry.source, root),
            version: entry.version ?? null,
            description: entry.description ?? null,
            fields: Option.getOrElse(decodeObject(raw), (): Readonly<Record<string, unknown>> => ({})),
          })),
        ),
      ),
    }
  })
}

/** A plugin's parts, from the files under its root, its `plugin.json`, its MCP configs and its marketplace entry. */
export type Parts = {
  readonly version: string | null
  readonly description: string | null
  /** Folders holding a `SKILL.md`, relative to the plugin root; `''` is the root itself. */
  readonly skills: readonly string[]
  readonly commands: readonly Command[]
  readonly agents: readonly Named[]
  readonly hooks: number
  /** Copilot CLI extensions, which pi cannot run. */
  readonly extensions: number
  readonly servers: Readonly<Record<string, Readonly<Record<string, unknown>>>>
}

export type Named = { readonly file: string; readonly name: string }

/** A command from a Markdown file of the plugin, or written inline in its manifest. */
export type Command =
  | { readonly _tag: 'File'; readonly name: string; readonly file: string }
  | { readonly _tag: 'Inline'; readonly name: string; readonly content: string }

/**
 * Reads the parts of a plugin the way Claude Code loads them. `files` lists every file under its root; `read` gives a
 * file's text, for the manifests the parts may be declared in. A `commands` or `agents` key replaces the default
 * folder, a `skills` key adds to it, and the MCP configs merge.
 */
export function partsOf<E, R>(
  files: readonly string[],
  read: (file: string) => Effect.Effect<Option.Option<string>, E, R>,
  entry: MarketplaceEntry,
): Effect.Effect<Parts, E, R> {
  return Effect.gen(function* () {
    const present = new Set(files)
    const readJson = (file: string) =>
      present.has(file) ? Effect.map(read(file), Option.flatMap(decodeObjectJson)) : Effect.succeed(Option.none())
    const manifests = yield* Effect.forEach(PLUGIN_FILES, readJson)
    const manifest = manifests.flatMap(Option.toArray)[0] ?? {}
    const values = (key: string) => [manifest[key], entry.fields[key]].filter((value) => value !== undefined)
    const paths = (key: string) => values(key).flatMap(pathsIn).map(normalize)
    const under = (dir: string) => files.filter((file) => dir === '' || file.startsWith(`${dir}/`))
    const inside = (dir: string, file: string) => (dir === '' ? file : file.slice(dir.length + 1))

    const skillDirs = (dir: string) =>
      present.has(dir === '' ? 'SKILL.md' : `${dir}/SKILL.md`)
        ? [dir]
        : under(dir)
            .filter((file) => /^[^/]+\/SKILL\.md$/.test(inside(dir, file)))
            .map((file) => file.slice(0, -'/SKILL.md'.length))
    // An entry whose source is the marketplace root and lists skills loads only those.
    const listedOnly =
      entry.source._tag === 'Local' && entry.source.path === '' && pathsIn(entry.fields.skills).length > 0
    const found = unique([...(listedOnly ? [] : skillDirs('skills')), ...paths('skills').flatMap(skillDirs)])
    const single = values('skills').length === 0 && under('skills').length === 0 && present.has('SKILL.md')
    const skills = single ? [''] : found

    const markdownIn = (dir: string, naming: (relative: string) => string) =>
      present.has(dir) && dir.endsWith('.md')
        ? [{ file: dir, name: naming(dir.split('/').at(-1) ?? dir) }]
        : under(dir)
            .filter((file) => file.endsWith('.md'))
            .map((file) => ({ file, name: naming(inside(dir, file)) }))
    const commandName = (relative: string) => relative.replace(/\.md$/, '').split('/').join(':')
    const agentName = (relative: string) => (relative.split('/').at(-1) ?? relative).replace(/(\.agent)?\.md$/, '')
    const fromFiles = (dir: string): readonly Command[] =>
      markdownIn(dir, commandName).map((named) => ({ _tag: 'File', ...named }))
    const commandsIn = (value: unknown): readonly Command[] =>
      typeof value === 'string' || Array.isArray(value)
        ? pathsIn(value).map(normalize).flatMap(fromFiles)
        : Object.entries(Option.getOrElse(decodeObject(value), (): Readonly<Record<string, unknown>> => ({}))).flatMap(
            ([name, item]): readonly Command[] =>
              Option.match(decodeCommandEntry(item), {
                onNone: () => [],
                onSome: (command) =>
                  command.source !== undefined
                    ? [{ _tag: 'File', name, file: normalize(command.source) }]
                    : command.content !== undefined
                      ? [{ _tag: 'Inline', name, content: command.content }]
                      : [],
              }),
          )
    const commands = uniqueBy(
      values('commands').length === 0 ? fromFiles('commands') : values('commands').flatMap(commandsIn),
      (command) => command.name,
    )
    const agentDirs = values('agents').length === 0 ? ['agents', 'com.github.copilot/agents'] : paths('agents')
    const agents = uniqueBy(
      agentDirs.flatMap((dir) => markdownIn(dir, agentName)).filter((agent) => !/(^|\/)README\.md$/i.test(agent.file)),
      (agent) => agent.file,
    )

    const hookFiles = HOOK_FILES.filter((file) => present.has(file))
    const inlineHooks = values('hooks')
      .flatMap((value) => (Array.isArray(value) ? value : [value]))
      .filter((value) => typeof value !== 'string').length
    const hooks =
      unique([...hookFiles, ...paths('hooks').filter((file) => file.endsWith('.json'))]).length + inlineHooks

    const extensions = unique(
      files.filter((file) => file.startsWith('com.github.copilot/extensions/')).map((file) => file.split('/')[2] ?? ''),
    ).filter((name) => name !== '').length

    const declaredServers = values('mcpServers').flatMap((value) => (Array.isArray(value) ? value : [value]))
    const serverFiles = [
      ...MCP_FILES,
      ...declaredServers.flatMap((value) => (typeof value === 'string' ? [normalize(value)] : [])),
    ]
    const serverDocs = [
      ...(yield* Effect.forEach(serverFiles, readJson)).flatMap(Option.toArray),
      ...declaredServers.flatMap((value) => (typeof value === 'string' ? [] : Option.toArray(decodeObject(value)))),
    ]
    const servers = Object.fromEntries(serverDocs.flatMap((doc) => Object.entries(serversIn(doc))))

    return {
      version: stringIn(manifest.version) ?? entry.version,
      description: entry.description ?? stringIn(manifest.description),
      skills,
      commands,
      agents,
      hooks,
      extensions,
      servers,
    }
  })
}

/** A server's command line or URL, as the import preview shows it. */
export function transportOf(server: Readonly<Record<string, unknown>>): string {
  const url = stringIn(server.url)
  if (url !== null) return url
  const args = Array.isArray(server.args) ? server.args.filter((arg) => typeof arg === 'string') : []
  return [stringIn(server.command) ?? '', ...args].join(' ').trim()
}

/**
 * The server as pi's `mcp.json` holds it, with the plugin's root and data folder in place of the placeholders both
 * tools expand when they start a plugin's server.
 */
export function withPluginPaths(value: unknown, root: string, data: string): unknown {
  if (typeof value === 'string') {
    return value
      .replaceAll(/\$\{(CLAUDE_PLUGIN_ROOT|PLUGIN_ROOT|COPILOT_PLUGIN_ROOT)\}/g, root)
      .replaceAll(/\$\{(CLAUDE_PLUGIN_DATA|PLUGIN_DATA|COPILOT_PLUGIN_DATA)\}/g, data)
  }
  if (Array.isArray(value)) return value.map((item) => withPluginPaths(item, root, data))
  return Option.match(decodeObject(value), {
    onNone: () => value,
    onSome: (object) =>
      Object.fromEntries(Object.entries(object).map(([key, item]) => [key, withPluginPaths(item, root, data)])),
  })
}

/** Whether pier has anything to write for the plugin: hooks and Copilot extensions alone are not imported. */
export function importable(parts: Parts): boolean {
  return parts.skills.length + parts.commands.length + parts.agents.length + Object.keys(parts.servers).length > 0
}

function sourceOf(source: RawSource, pluginRoot: string | null): PluginSource {
  if (typeof source === 'string') {
    if (/^[a-z]+:\/\//.test(source) || source.startsWith('git@')) {
      return { _tag: 'Git', url: source, ref: null, sha: null, path: '' }
    }
    const relative =
      pluginRoot === null || source.startsWith('./') || source.startsWith('../') ? source : `${pluginRoot}/${source}`
    return { _tag: 'Local', path: normalize(relative) }
  }
  const optional = (value: string | undefined) => value ?? null
  switch (source.source) {
    case 'github':
      return source.repo === undefined
        ? blocked(source.source)
        : {
            _tag: 'Git',
            url: `https://github.com/${source.repo}.git`,
            ref: optional(source.ref),
            sha: optional(source.sha),
            path: normalize(source.path ?? ''),
          }
    case 'url':
    case 'git':
    case 'git-subdir': {
      const url = source.url ?? null
      if (url === null) return blocked(source.source)
      return {
        _tag: 'Git',
        url: /^[\w.-]+\/[\w.-]+$/.test(url) ? `https://github.com/${url}.git` : url,
        ref: optional(source.ref),
        sha: optional(source.sha),
        path: normalize(source.path ?? ''),
      }
    }
    default:
      return blocked(source.source)
  }
}

function blocked(kind: string): PluginSource {
  return { _tag: 'Blocked', reason: `Unsupported source: ${kind}` }
}

function serversIn(
  doc: Readonly<Record<string, unknown>>,
): Readonly<Record<string, Readonly<Record<string, unknown>>>> {
  const nested = Option.getOrNull(decodeObject(doc.mcpServers)) ?? Option.getOrNull(decodeObject(doc.servers))
  const map = nested ?? doc
  return Object.fromEntries(
    Object.entries(map).flatMap(([name, value]) =>
      Option.toArray(
        Option.filter(decodeObject(value), (server) => 'command' in server || 'url' in server).pipe(
          Option.map((server) => [name, server] as const),
        ),
      ),
    ),
  )
}

function pathsIn(value: unknown): readonly string[] {
  if (typeof value === 'string') return [value]
  return Array.isArray(value) ? value.filter((item) => typeof item === 'string') : []
}

function stringIn(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function normalize(path: string): string {
  return path
    .split('/')
    .filter((part) => part !== '' && part !== '.')
    .join('/')
}

function unique<A>(items: readonly A[]): readonly A[] {
  return [...new Set(items)]
}

function uniqueBy<A>(items: readonly A[], key: (item: A) => string): readonly A[] {
  return [...new Map(items.map((item) => [key(item), item])).values()]
}

const RawSource = Schema.Union([
  Schema.String,
  Schema.Struct({
    source: Schema.String,
    repo: Schema.optionalKey(Schema.String),
    url: Schema.optionalKey(Schema.String),
    path: Schema.optionalKey(Schema.String),
    ref: Schema.optionalKey(Schema.String),
    sha: Schema.optionalKey(Schema.String),
  }),
])
type RawSource = typeof RawSource.Type

const decodeEntry = Schema.decodeUnknownOption(
  Schema.Struct({
    name: Schema.String,
    source: RawSource,
    version: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String),
  }),
)

const decodeMarketplace = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      metadata: Schema.optionalKey(Schema.NullOr(Schema.Struct({ pluginRoot: Schema.optionalKey(Schema.String) }))),
      plugins: Schema.Array(Schema.Unknown),
    }),
  ),
)

const ObjectSchema = Schema.Record(Schema.String, Schema.Unknown)
const decodeObject = Schema.decodeUnknownOption(ObjectSchema)
const decodeCommandEntry = Schema.decodeUnknownOption(
  Schema.Struct({ source: Schema.optionalKey(Schema.String), content: Schema.optionalKey(Schema.String) }),
)
const decodeObjectJson = Schema.decodeUnknownOption(Schema.fromJsonString(ObjectSchema))
