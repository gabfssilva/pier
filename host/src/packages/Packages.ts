import { homedir } from 'node:os'
import { stripVTControlCharacters } from 'node:util'
import type { ResolvedPaths } from '@earendil-works/pi-coding-agent'
import { DefaultPackageManager, SettingsManager } from '@earendil-works/pi-coding-agent'
import type { GalleryPackage, InstalledPackage, PackageResource, ResourceKind } from '@pier/protocol'
import { PackagesError, PluginRef } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Schema, Semaphore, Stream, SubscriptionRef } from 'effect'
import { HttpClient, HttpClientResponse } from 'effect/http'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import { McpConfig } from '../mcp/McpConfig.ts'
import { nameOfSource, resourceName, statusOf, unscoped, withResource } from './installed.ts'

/** The pi packages in pi's user settings, read with pi's own package manager and changed with the `pi` command. */
export class Packages extends Context.Service<
  Packages,
  {
    /** The installed packages, then the list again whenever pi's settings change. */
    readonly installed: Stream.Stream<readonly InstalledPackage[], PackagesError>
    /** The `pi-package` npm packages matching `query`, most relevant first. */
    search(query: string): Effect.Effect<readonly GalleryPackage[], PackagesError>
    install(source: string): Effect.Effect<void, PackagesError>
    /** Removes the package; for an imported plugin, also the MCP servers and agents the import added, and its folder. */
    remove(source: string): Effect.Effect<void, PackagesError>
    update(source: string): Effect.Effect<string, PackagesError>
    setEnabled(source: string, kind: ResourceKind, path: string, enabled: boolean): Effect.Effect<void, PackagesError>
  }
>()('pier/Packages') {
  static readonly layer = Layer.effect(
    Packages,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const http = (yield* HttpClient.HttpClient).pipe(HttpClient.filterStatusOk)
      const mcp = yield* McpConfig
      const lock = yield* Semaphore.make(1)
      const written = yield* SubscriptionRef.make(0)

      const settingsChanged = fs.watch(paths.agentDir).pipe(
        Stream.filter((event) => path.basename(event.path) === 'settings.json'),
        Stream.catchCause(() => Stream.empty),
      )

      const pi = (action: string, args: readonly string[]) =>
        run(paths.pi, args, { cwd: paths.home, env: { PI_CODING_AGENT_DIR: paths.agentDir } }).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) => new PackagesError({ message: `Could not run pi: ${cause.message}` })),
          Effect.flatMap((output) =>
            output.code === 0
              ? Effect.succeed(output.stdout)
              : Effect.fail(
                  new PackagesError({
                    message: lastLine(output.stderr) ?? lastLine(output.stdout) ?? `${action} failed`,
                  }),
                ),
          ),
        )

      const changing = <A>(effect: Effect.Effect<A, PackagesError>) =>
        lock
          .withPermits(1)(effect)
          .pipe(Effect.ensuring(SubscriptionRef.update(written, (count) => count + 1)))

      const manager = () => {
        const settingsManager = SettingsManager.create(paths.home, paths.agentDir, { projectTrusted: false })
        return {
          settingsManager,
          packages: new DefaultPackageManager({ cwd: paths.home, agentDir: paths.agentDir, settingsManager }),
        }
      }

      const resolve = Effect.tryPromise({
        try: async () => {
          const { packages } = manager()
          const configured = packages.listConfiguredPackages().filter((entry) => entry.scope === 'user')
          return { configured, resolved: await packages.resolve(async () => 'skip') }
        },
        catch: (cause) => new PackagesError({ message: `pi could not read its packages: ${String(cause)}` }),
      })

      const readJson = <A>(decode: (text: string) => Option.Option<A>, file: string) =>
        fs.readFileString(file).pipe(Effect.option, Effect.map(Option.flatMap(decode)))

      const describe = Effect.fnUntraced(function* (entry: Configured, resolved: ResolvedPaths) {
        const root = entry.installedPath ?? null
        const onDisk = root !== null && (yield* fs.exists(root).pipe(Effect.orElseSucceed(() => false)))
        const manifest = onDisk ? yield* readJson(decodeManifest, path.join(root, 'package.json')) : Option.none()
        const imported = onDisk ? yield* readJson(decodeImport, path.join(root, IMPORT_FILE)) : Option.none()
        const kinds: readonly ResourceKind[] = ['extensions', 'skills', 'prompts', 'themes']
        const resources: readonly PackageResource[] = kinds.flatMap((kind) =>
          resolved[kind]
            .filter((resource) => resource.metadata.source === entry.source && resource.metadata.scope === 'user')
            .map((resource) => {
              const relative = path.relative(resource.metadata.baseDir ?? path.dirname(resource.path), resource.path)
              return { kind, path: relative, name: resourceName(kind, relative), enabled: resource.enabled }
            }),
        )
        return {
          source: entry.source,
          name: Option.match(manifest, {
            onNone: () => nameOfSource(entry.source),
            onSome: (value) => unscoped(value.name),
          }),
          version: Option.getOrNull(Option.flatMap(manifest, (value) => Option.fromNullishOr(value.version))),
          description: Option.getOrNull(Option.flatMap(manifest, (value) => Option.fromNullishOr(value.description))),
          status: statusOf(onDisk, resources),
          resources,
          plugin: Option.getOrNull(Option.map(imported, (value) => value.ref)),
        } satisfies InstalledPackage
      })

      const current = Effect.gen(function* () {
        const { configured, resolved } = yield* resolve
        return yield* Effect.forEach(configured, (entry) => describe(entry, resolved), { concurrency: 8 })
      })

      const installed = Stream.merge(SubscriptionRef.changes(written), settingsChanged).pipe(
        Stream.debounce('200 millis'),
        Stream.mapEffect(() => current),
        Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
      )

      const search = Effect.fn('Packages.search')(function* (query: string) {
        const result = yield* http
          .get('https://registry.npmjs.org/-/v1/search', {
            urlParams: { text: `keywords:pi-package ${query}`.trim(), size: '30' },
          })
          .pipe(
            Effect.flatMap(HttpClientResponse.schemaBodyJson(NpmSearch)),
            Effect.timeout('15 seconds'),
            Effect.mapError(() => new PackagesError({ message: 'Could not reach the npm registry' })),
          )
        const sources = new Set(
          (yield* current).map((entry) => entry.source.replace(/^(npm:(?:@[^/@]+\/)?[^@]+)@.*$/, '$1')),
        )
        // npm fills the page with other pi packages once the matches run out; only the matches are shown.
        const words = query
          .toLowerCase()
          .split(/\s+/)
          .filter((word) => word !== '')
        return result.objects
          .filter(({ package: item }) => {
            const text = [item.name, item.description ?? '', ...(item.keywords ?? [])].join(' ').toLowerCase()
            return words.every((word) => text.includes(word))
          })
          .map(({ package: item }) => ({
            name: item.name,
            version: item.version,
            description: item.description ?? null,
            source: `npm:${item.name}`,
            installed: sources.has(`npm:${item.name}`),
          }))
      })

      // A local folder is installed by its absolute path, since pi resolves a relative one against its own cwd.
      const install = Effect.fn('Packages.install')(function* (source: string) {
        const trimmed = source.trim()
        const local = /^(\.{1,2}\/|\/|~\/)/.test(trimmed)
        const target = local ? path.resolve(trimmed.replace(/^~(?=\/)/, homedir())) : trimmed
        yield* changing(pi('Install', ['install', target]))
      })

      const remove = Effect.fn('Packages.remove')(function* (source: string) {
        yield* changing(
          Effect.gen(function* () {
            const entry = (yield* resolve).configured.find((item) => item.source === source)
            const root = entry?.installedPath ?? null
            const imported = root === null ? Option.none() : yield* readJson(decodeImport, path.join(root, IMPORT_FILE))
            yield* pi('Remove', ['remove', source])
            if (root === null || Option.isNone(imported)) return
            const { servers, agents } = imported.value
            if (servers.length > 0) {
              yield* mcp
                .update((current) =>
                  Object.fromEntries(Object.entries(current).filter(([name]) => !servers.includes(name))),
                )
                .pipe(Effect.mapError((error) => new PackagesError({ message: error.message })))
            }
            yield* Effect.forEach(agents, (file) => fs.remove(file).pipe(Effect.ignore))
            yield* fs.remove(root, { recursive: true }).pipe(Effect.ignore)
          }),
        )
      })

      const update = Effect.fn('Packages.update')(function* (source: string) {
        const output = yield* changing(pi('Update', ['update', source]))
        return lastLine(output) ?? 'Up to date'
      })

      const setEnabled = Effect.fn('Packages.setEnabled')(function* (
        source: string,
        kind: ResourceKind,
        resource: string,
        enabled: boolean,
      ) {
        yield* changing(
          Effect.tryPromise({
            try: async () => {
              const { settingsManager } = manager()
              const packages = settingsManager.getGlobalSettings().packages ?? []
              const next = withResource(packages, source, kind, resource, enabled)
              if (next === null) return `${source} is not in pi's settings`
              settingsManager.setPackages([...next])
              await settingsManager.flush()
              return null
            },
            catch: (cause) => new PackagesError({ message: `Could not write pi's settings: ${String(cause)}` }),
          }).pipe(
            Effect.flatMap((problem) =>
              problem === null ? Effect.void : Effect.fail(new PackagesError({ message: problem })),
            ),
          ),
        )
      })

      return Packages.of({ installed, search, install, remove, update, setEnabled })
    }),
  )
}

type Configured = ReturnType<DefaultPackageManager['listConfiguredPackages']>[number]

/** The file an imported plugin's package keeps what the import added outside it. */
export const IMPORT_FILE = 'pier-plugin.json'

export const ImportRecord = Schema.Struct({
  ref: PluginRef,
  /** The names the plugin's servers have in `mcp.json`. */
  servers: Schema.Array(Schema.String),
  /** The agent files written to pi's agents folder. */
  agents: Schema.Array(Schema.String),
})
export type ImportRecord = typeof ImportRecord.Type

function lastLine(text: string): string | null {
  return (
    text
      .split('\n')
      .map((line) => stripVTControlCharacters(line).trim())
      .filter((line) => line !== '')
      .at(-1) ?? null
  )
}

const decodeImport = Schema.decodeUnknownOption(Schema.fromJsonString(ImportRecord))

const decodeManifest = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      name: Schema.String,
      version: Schema.optionalKey(Schema.String),
      description: Schema.optionalKey(Schema.String),
    }),
  ),
)

const NpmSearch = Schema.Struct({
  objects: Schema.Array(
    Schema.Struct({
      package: Schema.Struct({
        name: Schema.String,
        version: Schema.String,
        description: Schema.optionalKey(Schema.String),
        keywords: Schema.optionalKey(Schema.Array(Schema.String)),
      }),
    }),
  ),
})
