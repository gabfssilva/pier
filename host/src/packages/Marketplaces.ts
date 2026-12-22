import { createHash, randomUUID } from 'node:crypto'
import { homedir } from 'node:os'
import type {
  ImportStep,
  InstalledPackage,
  Marketplace,
  MarketplaceKind,
  MarketplaceListing,
  MarketplacePlugin,
  PluginPreview,
  PluginRef,
} from '@pier/protocol'
import { PackagesError } from '@pier/protocol'
import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Schema,
  Semaphore,
  Stream,
  SubscriptionRef,
} from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import { McpConfig } from '../mcp/McpConfig.ts'
import type { ImportRecord } from './Packages.ts'
import { IMPORT_FILE, Packages } from './Packages.ts'
import type { MarketplaceEntry, Parts, PluginSource } from './plugin.ts'
import { importable, MARKETPLACE_FILES, parseMarketplace, partsOf, transportOf, withPluginPaths } from './plugin.ts'

/**
 * The plugin marketplaces of Claude Code and Copilot CLI, and the import that turns one of their plugins into a pi
 * package. Claude Code's marketplaces are read where Claude Code keeps them; Copilot CLI's default marketplace, and the
 * ones added here, are cloned by pier, shallow and sparse, and only the plugins looked at are checked out.
 */
export class Marketplaces extends Context.Service<
  Marketplaces,
  {
    listing(kind: MarketplaceKind): Stream.Stream<MarketplaceListing, PackagesError>
    add(kind: MarketplaceKind, source: string): Effect.Effect<void, PackagesError>
    remove(kind: MarketplaceKind, name: string): Effect.Effect<void, PackagesError>
    preview(ref: PluginRef): Effect.Effect<PluginPreview, PackagesError>
    /** Converts the plugin into a pi package and installs it, adding the `servers` the user approved to `mcp.json`. */
    importPlugin(ref: PluginRef, servers: readonly string[]): Stream.Stream<ImportStep, PackagesError>
    /** Imports an installed plugin again from its marketplace, keeping the servers approved before. */
    reimport(ref: PluginRef): Effect.Effect<string, PackagesError>
  }
>()('pier/Marketplaces') {
  static readonly layer = Layer.effect(
    Marketplaces,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const packages = yield* Packages
      const mcp = yield* McpConfig
      const scope = yield* Effect.scope
      const claudeDir = yield* Config.String('CLAUDE_CONFIG_DIR').pipe(
        Config.withDefault(path.join(homedir(), '.claude')),
      )
      const copilotDir = yield* Config.String('COPILOT_HOME').pipe(Config.withDefault(path.join(homedir(), '.copilot')))
      const addedFile = path.join(paths.home, 'marketplaces.json')
      const clonesDir = path.join(paths.home, 'marketplaces')
      const sourcesDir = path.join(paths.home, 'plugin-sources')
      const pluginsDir = path.join(paths.home, 'plugins')

      const empty: MarketplaceListing = { marketplaces: [], plugins: [], loading: true }
      const listings = {
        claude: yield* SubscriptionRef.make(empty),
        copilot: yield* SubscriptionRef.make(empty),
      }
      const loaded = yield* Ref.make<ReadonlySet<MarketplaceKind>>(new Set())
      const entries = yield* Ref.make<ReadonlyMap<string, Located>>(new Map())
      const previews = yield* Ref.make<ReadonlyMap<string, { readonly root: string; readonly parts: Parts }>>(new Map())
      const repoLocks = yield* Ref.make<ReadonlyMap<string, Semaphore.Semaphore>>(new Map())
      const importLock = yield* Semaphore.make(1)

      const failure = (message: string) => new PackagesError({ message })

      const git = (args: readonly string[], cwd?: string) =>
        run('git', args, cwd === undefined ? {} : { cwd }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) => failure(`Could not run git: ${cause.message}`)),
          Effect.flatMap((output) =>
            output.code === 0
              ? Effect.succeed(output.stdout)
              : Effect.fail(failure(lastLine(output.stderr) ?? `git ${args[0] ?? ''} failed`)),
          ),
        )

      const exists = (file: string) => fs.exists(file).pipe(Effect.orElseSucceed(() => false))
      const readText = (file: string) => fs.readFileString(file).pipe(Effect.option)

      /** Runs `effect` alone among the git commands on one checkout, whose index allows one writer at a time. */
      const serially = <A, E>(dir: string, effect: Effect.Effect<A, E>) =>
        Effect.gen(function* () {
          const lock = yield* Ref.modify(repoLocks, (map) => {
            const existing = map.get(dir)
            if (existing !== undefined) return [existing, map] as const
            const created = Semaphore.makeUnsafe(1)
            return [created, new Map([...map, [dir, created]])] as const
          })
          return yield* lock.withPermits(1)(effect)
        })

      const specsOf = Effect.fnUntraced(function* (kind: MarketplaceKind) {
        const added = (yield* readAdded)[kind].map((item): Spec => specOfSource(kind, item.name, item.source, true))
        if (kind === 'claude') {
          const known = Option.getOrElse(
            Option.flatMap(yield* readText(path.join(claudeDir, 'plugins', 'known_marketplaces.json')), decodeKnown),
            () => ({}),
          )
          const own = Object.entries(known).map(
            ([name, item]): Spec => ({
              kind,
              name,
              source: item.source.repo ?? item.source.url ?? item.source.path ?? item.installLocation,
              dir: item.installLocation,
              remote: null,
              removable: false,
            }),
          )
          return [...own, ...added]
        }
        const settings = Option.getOrElse(
          Option.flatMap(yield* readText(path.join(copilotDir, 'settings.json')), decodeCopilotSettings),
          (): CopilotSettings => ({}),
        )
        const extra = Object.entries(settings.extraKnownMarketplaces ?? {}).flatMap(([name, item]) => {
          const source = item.source.repo ?? item.source.url ?? item.source.path
          return source === undefined ? [] : [specOfSource(kind, name, source, false)]
        })
        const defaults: Spec = {
          kind,
          name: 'awesome-copilot',
          source: 'github/awesome-copilot',
          dir: path.join(clonesDir, kind, 'awesome-copilot'),
          // The plugins on main declare their parts; CI publishes them assembled to this branch, which is what Copilot
          // CLI installs.
          remote: { url: 'https://github.com/github/awesome-copilot.git', ref: 'marketplace' },
          removable: false,
        }
        return [defaults, ...extra, ...added]
      })

      function specOfSource(kind: MarketplaceKind, name: string, source: string, removable: boolean): Spec {
        const folder = /^(\/|~\/|\.{1,2}\/)/.test(source)
        return {
          kind,
          name,
          source,
          dir: folder ? path.resolve(source.replace(/^~(?=\/)/, homedir())) : path.join(clonesDir, kind, name),
          remote: folder ? null : { url: gitUrl(source), ref: null },
          removable,
        }
      }

      const readAdded = readText(addedFile).pipe(
        Effect.map(Option.flatMap(decodeAdded)),
        Effect.map(Option.getOrElse((): AddedFile => ({ claude: [], copilot: [] }))),
      )

      const writeAdded = (value: AddedFile) =>
        fs.makeDirectory(paths.home, { recursive: true }).pipe(
          Effect.andThen(fs.writeFileString(`${addedFile}.pier-tmp`, `${JSON.stringify(value, null, 2)}\n`)),
          Effect.andThen(fs.rename(`${addedFile}.pier-tmp`, addedFile)),
          Effect.mapError((cause) => failure(`Could not write ${addedFile}: ${cause.message}`)),
        )

      /** Clones a marketplace pier keeps, or brings its clone up to date, with only its manifests checked out. */
      const sync = Effect.fnUntraced(function* (spec: Spec) {
        const remote = spec.remote
        if (remote === null) return
        yield* serially(
          spec.dir,
          Effect.gen(function* () {
            if (yield* exists(path.join(spec.dir, '.git'))) {
              yield* git(['fetch', '--depth', '1', '--filter=blob:none', 'origin', remote.ref ?? 'HEAD'], spec.dir)
              yield* git(['reset', '--hard', '--quiet', 'FETCH_HEAD'], spec.dir)
              return
            }
            yield* fs.makeDirectory(path.dirname(spec.dir), { recursive: true }).pipe(Effect.orDie)
            const branch = remote.ref === null ? [] : ['--branch', remote.ref]
            yield* git([
              'clone',
              '--quiet',
              '--depth',
              '1',
              '--filter=blob:none',
              '--sparse',
              ...branch,
              remote.url,
              spec.dir,
            ])
            yield* git(['sparse-checkout', 'add', '.claude-plugin', '.github/plugin', '.plugin'], spec.dir)
          }),
        )
      })

      const readManifest = Effect.fnUntraced(function* (dir: string) {
        for (const file of MARKETPLACE_FILES) {
          const text = yield* readText(path.join(dir, file))
          if (Option.isSome(text)) return parseMarketplace(text.value)
        }
        return Option.none()
      })

      const loadSpec = Effect.fnUntraced(function* (spec: Spec) {
        const synced = yield* Effect.result(sync(spec))
        const manifest = yield* readManifest(spec.dir)
        const located = Option.match(manifest, {
          onNone: () => [],
          onSome: (file) =>
            file.plugins.map(
              (entry): Located => ({
                spec,
                entry,
                key: keyOf({ kind: spec.kind, marketplace: spec.name, plugin: entry.name }),
              }),
            ),
        })
        const error = Option.isSome(manifest)
          ? null
          : synced._tag === 'Failure'
            ? synced.failure.message
            : `No marketplace.json in ${spec.source}`
        return { spec, located, error }
      })

      const refresh = Effect.fnUntraced(function* (kind: MarketplaceKind) {
        const specs = yield* specsOf(kind)
        yield* SubscriptionRef.update(listings[kind], (current) => ({ ...current, loading: true }))
        const results = yield* Effect.forEach(specs, loadSpec, { concurrency: 3 })
        yield* Ref.update(
          entries,
          (map) =>
            new Map([
              ...[...map].filter(([, item]) => item.spec.kind !== kind),
              ...results.flatMap((result) => result.located.map((item) => [item.key, item] as const)),
            ]),
        )
        yield* Ref.update(previews, (map) => new Map([...map].filter(([key]) => !key.startsWith(`${kind}/`))))
        // Personal marketplaces are small and come first; the big public directories follow.
        const ordered = [...results].sort((a, b) => a.located.length - b.located.length)
        yield* SubscriptionRef.set(listings[kind], {
          loading: false,
          marketplaces: ordered.map(
            (result): Marketplace => ({
              kind,
              name: result.spec.name,
              source: result.spec.source,
              plugins: result.located.length,
              removable: result.spec.removable,
              error: result.error,
            }),
          ),
          plugins: ordered.flatMap((result) =>
            result.located.map(
              (item): MarketplacePlugin => ({
                ref: { kind, marketplace: item.spec.name, plugin: item.entry.name },
                version: item.entry.version,
                description: item.entry.description,
                installed: false,
                blocked: item.entry.source._tag === 'Blocked' ? item.entry.source.reason : null,
              }),
            ),
          ),
        })
      })

      const listing = (kind: MarketplaceKind) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const first = yield* Ref.modify(loaded, (set) => [!set.has(kind), new Set([...set, kind])] as const)
            if (first) {
              yield* refresh(kind).pipe(
                Effect.catchCause((cause) => Effect.logWarning('Could not list marketplaces', cause)),
                Effect.forkIn(scope),
              )
            }
            return Stream.zipLatest(SubscriptionRef.changes(listings[kind]), packages.installed).pipe(
              Stream.map(([current, installed]) => withInstalled(current, installed)),
            )
          }),
        )

      const add = Effect.fn('Marketplaces.add')(function* (kind: MarketplaceKind, source: string) {
        const trimmed = source.trim()
        const folder = /^(\/|~\/|\.{1,2}\/)/.test(trimmed)
        const staging = path.join(clonesDir, kind, `.adding-${randomUUID()}`)
        const dir = folder ? path.resolve(trimmed.replace(/^~(?=\/)/, homedir())) : staging
        if (!folder) {
          yield* fs.makeDirectory(path.dirname(staging), { recursive: true }).pipe(Effect.orDie)
          yield* git(['clone', '--quiet', '--depth', '1', '--filter=blob:none', '--sparse', gitUrl(trimmed), staging])
          yield* git(['sparse-checkout', 'add', '.claude-plugin', '.github/plugin', '.plugin'], staging)
        }
        const manifest = yield* readManifest(dir)
        const discard = folder ? Effect.void : fs.remove(staging, { recursive: true }).pipe(Effect.ignore)
        if (Option.isNone(manifest)) {
          yield* discard
          return yield* failure(`No marketplace.json in ${trimmed}`)
        }
        const name = manifest.value.name
        const specs = yield* specsOf(kind)
        if (specs.some((spec) => spec.name === name)) {
          yield* discard
          return yield* failure(`A marketplace named ${name} is already listed`)
        }
        if (!folder) {
          yield* fs
            .rename(staging, path.join(clonesDir, kind, name))
            .pipe(Effect.mapError((cause) => failure(cause.message)))
        }
        const current = yield* readAdded
        yield* writeAdded({ ...current, [kind]: [...current[kind], { name, source: trimmed }] })
        yield* refresh(kind)
      })

      const remove = Effect.fn('Marketplaces.remove')(function* (kind: MarketplaceKind, name: string) {
        const current = yield* readAdded
        if (!current[kind].some((item) => item.name === name)) {
          return yield* failure(`${name} was not added in pier, so pier does not remove it`)
        }
        const spec = (yield* specsOf(kind)).find((item) => item.name === name)
        yield* writeAdded({ ...current, [kind]: current[kind].filter((item) => item.name !== name) })
        if (spec !== undefined && spec.remote !== null)
          yield* fs.remove(spec.dir, { recursive: true }).pipe(Effect.ignore)
        yield* refresh(kind)
      })

      const locate = Effect.fnUntraced(function* (ref: PluginRef) {
        if (!(yield* Ref.get(loaded)).has(ref.kind)) {
          yield* Ref.update(loaded, (set) => new Set([...set, ref.kind]))
          yield* refresh(ref.kind)
        }
        const found = (yield* Ref.get(entries)).get(keyOf(ref))
        if (found === undefined) return yield* failure(`${ref.plugin} is not in the ${ref.marketplace} marketplace`)
        return found
      })

      /** The plugin's folder on disk, checked out or fetched first when pier keeps it. */
      const fetchPlugin = Effect.fnUntraced(function* (item: Located) {
        const source: PluginSource = item.entry.source
        switch (source._tag) {
          case 'Blocked':
            return yield* failure(source.reason)
          case 'Local': {
            const root = path.join(item.spec.dir, source.path)
            // pier's clones hold only the manifests until a plugin is read; a plugin at the root is the whole repo.
            if (item.spec.remote !== null && (source.path === '' || !(yield* exists(root)))) {
              const widen =
                source.path === '' ? ['sparse-checkout', 'disable'] : ['sparse-checkout', 'add', source.path]
              yield* serially(item.spec.dir, git(widen, item.spec.dir))
            }
            if (!(yield* exists(root))) return yield* failure(`${source.path} is missing from ${item.spec.source}`)
            return root
          }
          case 'Git': {
            const id = createHash('sha256')
              .update(JSON.stringify([source.url, source.ref, source.sha, source.path]))
              .digest('hex')
              .slice(0, 16)
            const dir = path.join(sourcesDir, id)
            const root = path.join(dir, source.path)
            yield* serially(
              dir,
              Effect.gen(function* () {
                if (yield* exists(path.join(dir, '.git'))) return
                yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.orDie)
                yield* git(['init', '--quiet'], dir)
                yield* git(['remote', 'add', 'origin', source.url], dir)
                if (source.path !== '') yield* git(['sparse-checkout', 'set', source.path], dir)
                const wanted = source.sha ?? source.ref ?? 'HEAD'
                yield* git(['fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', wanted], dir).pipe(
                  Effect.catch((error) =>
                    source.sha === null
                      ? Effect.fail(error)
                      : git(
                          ['fetch', '--quiet', '--depth', '1', '--filter=blob:none', 'origin', source.ref ?? 'HEAD'],
                          dir,
                        ),
                  ),
                  Effect.tapError(() => fs.remove(dir, { recursive: true }).pipe(Effect.ignore)),
                )
                yield* git(['checkout', '--quiet', 'FETCH_HEAD'], dir)
              }),
            )
            if (!(yield* exists(root))) return yield* failure(`${source.path} is missing from ${source.url}`)
            return root
          }
        }
      })

      const filesUnder = (root: string) =>
        run(
          'find',
          ['.', '(', '-name', '.git', '-o', '-name', 'node_modules', ')', '-prune', '-o', '-type', 'f', '-print'],
          {
            cwd: root,
          },
        ).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) => failure(cause.message)),
          Effect.map((output) =>
            output.stdout
              .split('\n')
              .filter((line) => line.startsWith('./'))
              .map((line) => line.slice(2)),
          ),
        )

      const inspect = Effect.fnUntraced(function* (ref: PluginRef) {
        const item = yield* locate(ref)
        const cached = (yield* Ref.get(previews)).get(item.key)
        if (cached !== undefined) return cached
        const root = yield* fetchPlugin(item)
        const files = yield* filesUnder(root)
        const parts = yield* partsOf(files, (file) => readText(path.join(root, file)), item.entry)
        yield* Ref.update(previews, (map) => new Map([...map, [item.key, { root, parts }]]))
        return { root, parts }
      })

      const destinationOf = (ref: PluginRef) => path.join(pluginsDir, ref.kind, ref.marketplace, ref.plugin)

      const preview = Effect.fn('Marketplaces.preview')(function* (ref: PluginRef) {
        const { parts } = yield* inspect(ref)
        const record = yield* readText(path.join(destinationOf(ref), IMPORT_FILE)).pipe(
          Effect.map(Option.flatMap(decodeRecord)),
        )
        return {
          version: parts.version,
          description: parts.description,
          skills: parts.skills.length,
          commands: parts.commands.length,
          agents: parts.agents.length,
          hooks: parts.hooks,
          extensions: parts.extensions,
          mcpServers: Object.entries(parts.servers).map(([name, server]) => ({ name, transport: transportOf(server) })),
          added: Option.match(record, { onNone: () => [], onSome: (value) => value.servers }),
        } satisfies PluginPreview
      })

      /** Writes the plugin as a pi package and installs it, emitting each part as it starts and as it is written. */
      const convert = (ref: PluginRef, approved: readonly string[], previous: ImportRecord | null) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const { root, parts } = yield* inspect(ref)
            const unknown = approved.filter((name) => !(name in parts.servers))
            if (unknown.length > 0) return yield* failure(`${ref.plugin} has no MCP server named ${unknown.join(', ')}`)
            if (!importable(parts))
              return yield* failure(`${ref.plugin} has nothing pi can use: no skills, commands, agents or MCP servers`)
            const dest = destinationOf(ref)
            const staging = `${dest}.pier-tmp`
            const data = path.join(paths.home, 'plugin-data', ref.kind, ref.marketplace, ref.plugin)
            const agentsDir = path.join(paths.agentDir, 'agents')
            const written = yield* Ref.make<{
              readonly agents: readonly string[]
              readonly servers: readonly string[]
            }>({
              agents: [],
              servers: [],
            })
            const io = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
              effect.pipe(Effect.mapError((cause) => failure(cause.message)))

            const copyTree = Effect.gen(function* () {
              yield* fs.remove(staging, { recursive: true }).pipe(Effect.ignore)
              yield* io(fs.makeDirectory(path.join(staging, 'plugin'), { recursive: true }))
              const copied = yield* run('rsync', [
                '-a',
                '--exclude',
                '.git',
                '--exclude',
                'node_modules',
                `${root}/`,
                `${staging}/plugin/`,
              ]).pipe(
                Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
                Effect.mapError((cause) => failure(cause.message)),
              )
              if (copied.code !== 0) return yield* failure(lastLine(copied.stderr) ?? 'Could not copy the plugin')
            })

            const copyCommands = Effect.forEach(parts.commands, (command) => {
              const target = path.join(staging, 'prompts', `${command.name}.md`)
              return io(fs.makeDirectory(path.join(staging, 'prompts'), { recursive: true })).pipe(
                Effect.andThen(
                  io(
                    command._tag === 'File'
                      ? fs.copyFile(path.join(root, command.file), target)
                      : fs.writeFileString(target, command.content),
                  ),
                ),
              )
            })

            const ours = new Set(previous?.agents ?? [])
            const copyAgents = Effect.forEach(parts.agents, (agent) =>
              Effect.gen(function* () {
                yield* io(fs.makeDirectory(agentsDir, { recursive: true }))
                const plain = path.join(agentsDir, `${agent.name}.md`)
                const target =
                  ours.has(plain) || !(yield* exists(plain))
                    ? plain
                    : path.join(agentsDir, `${ref.plugin}-${agent.name}.md`)
                yield* io(fs.copyFile(path.join(root, agent.file), target))
                yield* Ref.update(written, (state) => ({ ...state, agents: [...state.agents, target] }))
              }),
            )

            const finish = Effect.gen(function* () {
              const manifest = {
                name: ref.plugin,
                version: parts.version ?? '0.0.0',
                ...(parts.description === null ? {} : { description: parts.description }),
                keywords: ['pi-package'],
                pi: {
                  skills: parts.skills.map((dir) => (dir === '' ? './plugin' : `./plugin/${dir}`)),
                  prompts: parts.commands.length > 0 ? ['./prompts'] : [],
                },
              }
              yield* io(
                fs.writeFileString(path.join(staging, 'package.json'), `${JSON.stringify(manifest, null, 2)}\n`),
              )
              yield* io(fs.makeDirectory(data, { recursive: true }))
              yield* fs.remove(dest, { recursive: true }).pipe(Effect.ignore)
              yield* io(fs.rename(staging, dest))
              if (previous === null) yield* packages.install(dest)
            })

            // A server keeps its own name unless another server has it already, which an import never replaces.
            const owned = new Set(previous?.servers ?? [])
            const addServers = mcp
              .modify((current) => {
                const named = approved.map((name) => {
                  const free = owned.has(name) || !(name in current)
                  return [free ? name : `${ref.plugin}-${name}`, name] as const
                })
                const servers = Object.fromEntries(
                  named.map(([as, name]) => [
                    as,
                    recordIn(withPluginPaths(parts.servers[name], path.join(dest, 'plugin'), data)),
                  ]),
                )
                return [named.map(([as]) => as), { ...current, ...servers }] as const
              })
              .pipe(
                Effect.flatMap((names) => Ref.update(written, (state) => ({ ...state, servers: names }))),
                Effect.mapError((error) => failure(error.message)),
              )

            const record = Effect.gen(function* () {
              const state = yield* Ref.get(written)
              const value: ImportRecord = { ref, servers: state.servers, agents: state.agents }
              yield* io(fs.writeFileString(path.join(dest, IMPORT_FILE), `${JSON.stringify(value, null, 2)}\n`))
            })

            const step = (part: ImportStep['part'], work: Effect.Effect<unknown, PackagesError>) =>
              Stream.concat(
                Stream.make<[ImportStep]>({ part, state: 'working' }),
                Stream.concat(Stream.fromEffectDrain(work), Stream.make<[ImportStep]>({ part, state: 'done' })),
              )
            const silent = (work: Effect.Effect<unknown, PackagesError>) => Stream.fromEffectDrain(work)

            return Stream.concat(
              parts.skills.length > 0 ? step('skills', copyTree) : silent(copyTree),
              Stream.concat(
                parts.commands.length > 0 ? step('commands', copyCommands) : Stream.empty,
                Stream.concat(
                  parts.agents.length > 0 ? step('agents', copyAgents) : Stream.empty,
                  Stream.concat(
                    silent(finish),
                    Stream.concat(approved.length > 0 ? step('mcpServers', addServers) : Stream.empty, silent(record)),
                  ),
                ),
              ),
            )
          }),
        )

      const importPlugin = (ref: PluginRef, servers: readonly string[]) =>
        Stream.unwrap(
          Effect.acquireRelease(importLock.take(1), () => importLock.release(1)).pipe(
            Effect.as(convert(ref, servers, null)),
          ),
        )

      const reimport = Effect.fn('Marketplaces.reimport')(function* (ref: PluginRef) {
        const previous = yield* readText(path.join(destinationOf(ref), IMPORT_FILE)).pipe(
          Effect.map(Option.flatMap(decodeRecord)),
        )
        if (Option.isNone(previous)) return yield* failure(`${ref.plugin} was not imported by pier`)
        yield* Ref.update(loaded, (set) => new Set([...set, ref.kind]))
        yield* refresh(ref.kind)
        const parts = (yield* inspect(ref)).parts
        const approved = Object.keys(parts.servers).filter(
          (name) => previous.value.servers.includes(name) || previous.value.servers.includes(`${ref.plugin}-${name}`),
        )
        yield* importLock.withPermits(1)(Stream.runDrain(convert(ref, approved, previous.value)))
        return parts.version === null ? 'Imported again' : `Imported ${parts.version} again`
      })

      return Marketplaces.of({ listing, add, remove, preview, importPlugin, reimport })
    }),
  )
}

type Spec = {
  readonly kind: MarketplaceKind
  readonly name: string
  readonly source: string
  /** The marketplace's checkout. */
  readonly dir: string
  /** Where pier clones it from; null when another program keeps the checkout, or it is a folder. */
  readonly remote: { readonly url: string; readonly ref: string | null } | null
  readonly removable: boolean
}

type Located = { readonly spec: Spec; readonly entry: MarketplaceEntry; readonly key: string }

function keyOf(ref: PluginRef): string {
  return `${ref.kind}/${ref.marketplace}/${ref.plugin}`
}

function withInstalled(listing: MarketplaceListing, installed: readonly InstalledPackage[]): MarketplaceListing {
  const keys = new Set(installed.flatMap((item) => (item.plugin === null ? [] : [keyOf(item.plugin)])))
  return {
    ...listing,
    plugins: listing.plugins.map((plugin) => ({ ...plugin, installed: keys.has(keyOf(plugin.ref)) })),
  }
}

/** `owner/repo` is a GitHub repository; anything else is a URL git understands. */
export function gitUrl(source: string): string {
  return /^[\w.-]+\/[\w.-]+$/.test(source) ? `https://github.com/${source}.git` : source
}

function recordIn(value: unknown): Readonly<Record<string, unknown>> {
  return Option.getOrElse(decodeObject(value), (): Readonly<Record<string, unknown>> => ({}))
}

function lastLine(text: string): string | null {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .at(-1) ?? null
  )
}

const Added = Schema.Array(Schema.Struct({ name: Schema.String, source: Schema.String }))
const AddedFile = Schema.Struct({ claude: Added, copilot: Added })
type AddedFile = typeof AddedFile.Type
const decodeAdded = Schema.decodeUnknownOption(Schema.fromJsonString(AddedFile))

const SourceFields = Schema.Struct({
  repo: Schema.optionalKey(Schema.String),
  url: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
})

const decodeKnown = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Record(Schema.String, Schema.Struct({ source: SourceFields, installLocation: Schema.String })),
  ),
)

const CopilotSettings = Schema.Struct({
  extraKnownMarketplaces: Schema.optionalKey(Schema.Record(Schema.String, Schema.Struct({ source: SourceFields }))),
})
type CopilotSettings = typeof CopilotSettings.Type
const decodeCopilotSettings = Schema.decodeUnknownOption(Schema.fromJsonString(CopilotSettings))

const decodeRecord = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      ref: Schema.Struct({
        kind: Schema.Literals(['claude', 'copilot']),
        marketplace: Schema.String,
        plugin: Schema.String,
      }),
      servers: Schema.Array(Schema.String),
      agents: Schema.Array(Schema.String),
    }),
  ),
)

const decodeObject = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Unknown))
