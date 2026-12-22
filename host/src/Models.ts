import type { AutoRule, ComposerDefaults, ModelRef, ModelSettings, ThinkingLevel } from '@pier/protocol'
import { PiError, SettingsError, ThinkingLevel as ThinkingLevelSchema } from '@pier/protocol'
import {
  Clock,
  Context,
  Duration,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Schema,
  Stream,
  SubscriptionRef,
} from 'effect'
import { HttpClient } from 'effect/http'
import { ChildProcessSpawner } from 'effect/process'
import type { AutoConfig, LastRoute } from './auto.ts'
import { decodeAutoConfig, decodeLastRoute, defaultAutoConfig, LAST_ROUTE_FILE } from './auto.ts'
import type { Catalog } from './catalog.ts'
import { catalogOf, codemodeIn, lookup, loopbackAddress, providersOf } from './catalog.ts'
import { HostPaths } from './HostPaths.ts'
import { spawnPi } from './pi/PiProcess.ts'
import { ModelList, PiModel } from './pi/wire.ts'
import { openTerminal, shellQuote } from './terminal.ts'

/** pi's models, pi's defaults and pier's `auto` rules, as the Models settings and the composers show them. */
export class Models extends Context.Service<
  Models,
  {
    /** pi's catalog: empty until pi has listed its models, then every reload. */
    readonly catalog: Stream.Stream<Catalog>
    /** The Models settings, with the latest decision of `auto` as the extension wrote it. */
    readonly settings: Stream.Stream<SettingsView, PiError | SettingsError>
    composerDefaults(cwd: string, trusted: boolean): Effect.Effect<ComposerDefaults>
    /** Whether `defaultTools` turns codemode on in `cwd`; a project's own setting counts only when it is trusted. */
    codemodeDefault(cwd: string, trusted: boolean): Effect.Effect<boolean>
    setDefaultModel(model: ModelRef | null, level: ThinkingLevel | null): Effect.Effect<void, SettingsError>
    setAutoRules(rules: readonly AutoRule[]): Effect.Effect<void, SettingsError>
    setModelInAuto(model: ModelRef, inAuto: boolean): Effect.Effect<void, SettingsError>
    /** Opens Terminal with `pi auth login` and waits until the provider's credential changed; returns when. */
    signIn(provider: string): Effect.Effect<number, PiError>
  }
>()('pier/Models') {
  static readonly layer = Layer.effect(
    Models,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const http = yield* HttpClient.HttpClient
      const paths = yield* HostPaths
      const scope = yield* Effect.scope
      const settingsFile = path.join(paths.agentDir, 'settings.json')
      const authFile = path.join(paths.agentDir, 'auth.json')
      const autoFile = path.join(paths.home, 'auto.json')

      type Loaded =
        | { readonly _tag: 'Loading' }
        | { readonly _tag: 'Ready'; readonly catalog: Catalog }
        | { readonly _tag: 'Failed'; readonly error: PiError }
      const loaded = yield* SubscriptionRef.make<Loaded>({ _tag: 'Loading' })
      // Bumped after each write pier makes, so the page shows it at once: a watcher sees an atomic rename only as the
      // temp file going away.
      const written = yield* SubscriptionRef.make(0)

      // Each model is decoded on its own, so one odd entry hides that model and not the page. Decoding drops every
      // field the schema does not name, which keeps headers and credentials out of the host.
      const load = Effect.gen(function* () {
        const pi = yield* spawnPi(paths, paths.home, ['--no-session'], () => Effect.void)
        const data = yield* pi.request({ type: 'get_available_models' })
        const list = yield* Schema.decodeUnknownEffect(ModelList)(data).pipe(
          Effect.mapError(() => new PiError({ message: 'pi answered get_available_models with an unexpected shape' })),
        )
        return catalogOf(list.models.flatMap((model) => Option.toArray(decodeModel(model))))
      }).pipe(Effect.scoped, Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))

      const reload = load.pipe(
        Effect.matchEffect({
          onFailure: (error) =>
            SubscriptionRef.update(
              loaded,
              (current): Loaded => (current._tag === 'Ready' ? current : { _tag: 'Failed', error }),
            ).pipe(Effect.andThen(Effect.logWarning(`Could not list pi's models: ${error.message}`))),
          onSuccess: (catalog) => SubscriptionRef.set(loaded, { _tag: 'Ready', catalog }),
        }),
      )

      yield* fs.makeDirectory(paths.home, { recursive: true }).pipe(Effect.ignore)
      const watched = (dir: string, names: readonly string[]) =>
        fs.watch(dir).pipe(
          Stream.filter((event) => names.includes(path.basename(event.path))),
          Stream.catchCause(() => Stream.empty),
        )
      const piFilesChanged = watched(paths.agentDir, ['settings.json', 'models.json', 'auth.json'])
      const autoChanged = watched(paths.home, ['auto.json', LAST_ROUTE_FILE])

      yield* reload.pipe(Effect.forkIn(scope))
      yield* piFilesChanged.pipe(
        Stream.debounce('500 millis'),
        Stream.runForEach(() => reload),
        Effect.forkIn(scope),
      )

      const readJson = <A>(decode: (text: string) => Option.Option<A>, file: string) =>
        fs.readFileString(file).pipe(Effect.option, Effect.map(Option.flatMap(decode)))

      const piSettings = readJson(decodePiSettings, settingsFile).pipe(
        Effect.map(Option.getOrElse((): PiSettings => ({}))),
      )

      const defaultsOf = (settings: PiSettings) => ({
        model:
          settings.defaultProvider === undefined || settings.defaultModel === undefined
            ? null
            : { provider: settings.defaultProvider, id: settings.defaultModel },
        level: Option.getOrNull(decodeLevel(settings.defaultThinkingLevel)),
      })

      const autoConfig = Effect.gen(function* () {
        const saved = yield* readJson(decodeAutoConfig, autoFile)
        if (Option.isSome(saved)) return saved.value
        const defaults = defaultsOf(yield* piSettings)
        return defaultAutoConfig(defaults.model, defaults.level)
      })

      const accounts = (catalog: Catalog) =>
        Effect.gen(function* () {
          const stored = yield* readJson(decodeAuthFile, authFile).pipe(
            Effect.map(Option.getOrElse((): AuthFile => ({}))),
          )
          const locals = [
            ...new Set(
              [...catalog.values()].map((entry) => entry.baseUrl).filter((url) => loopbackAddress(url) !== null),
            ),
          ]
          const reachable = yield* Effect.forEach(
            locals,
            (url) =>
              http.get(url).pipe(
                Effect.timeout('1 second'),
                Effect.as([url, true] as const),
                Effect.orElseSucceed(() => [url, false] as const),
              ),
            { concurrency: 4 },
          )
          return {
            stored: new Map(
              Object.entries(stored).map(
                ([id, credential]) => [id, credential.type === 'oauth' ? 'oauth' : 'api_key'] as const,
              ),
            ),
            reachable: new Map(reachable),
          }
        })

      const catalog = SubscriptionRef.changes(loaded).pipe(
        Stream.map((state) => (state._tag === 'Ready' ? state.catalog : EMPTY_CATALOG)),
      )

      const ready = SubscriptionRef.changes(loaded).pipe(
        Stream.flatMap((state) =>
          state._tag === 'Ready'
            ? Stream.succeed(state.catalog)
            : state._tag === 'Failed'
              ? Stream.fail(state.error)
              : Stream.empty,
        ),
      )

      // Local servers are probed again every few seconds, so a server that starts or stops shows while the page is open.
      const settings = Stream.zipLatestAll(
        ready,
        Stream.merge(SubscriptionRef.changes(written), Stream.merge(autoChanged, piFilesChanged)).pipe(
          Stream.debounce('100 millis'),
        ),
        Stream.tick(Duration.seconds(5)),
      ).pipe(
        Stream.mapEffect(([current]) =>
          Effect.gen(function* () {
            const defaults = defaultsOf(yield* piSettings)
            const auto = yield* autoConfig
            const inAuto = (ref: ModelRef) => auto.inAuto.some((model) => sameRef(model, ref))
            return {
              defaultModel: defaults.model,
              defaultLevel: defaults.level,
              auto: auto.rules,
              route: Option.getOrNull(yield* readJson(decodeLastRoute, path.join(paths.home, LAST_ROUTE_FILE))),
              providers: providersOf(current, yield* accounts(current), inAuto),
              models: [...current.values()].map((entry) => entry.info),
            } satisfies SettingsView
          }),
        ),
        Stream.changesWith((a, b) => JSON.stringify(a) === JSON.stringify(b)),
        Stream.onStart(reload.pipe(Effect.forkIn(scope), Effect.asVoid)),
      )

      const codemodeDefault = Effect.fn('Models.codemodeDefault')(function* (cwd: string, trusted: boolean) {
        const global = (yield* piSettings).defaultTools ?? null
        const project = trusted
          ? Option.flatMap(yield* readJson(decodePiSettings, path.join(cwd, '.pi', 'settings.json')), (settings) =>
              Option.fromNullishOr(settings.defaultTools),
            )
          : Option.none()
        return codemodeIn(Option.getOrElse(project, () => global))
      })

      const composerDefaults = Effect.fn('Models.composerDefaults')(function* (cwd: string, trusted: boolean) {
        const defaults = defaultsOf(yield* piSettings)
        const state = yield* SubscriptionRef.get(loaded)
        const entry = defaults.model === null || state._tag !== 'Ready' ? null : lookup(state.catalog, defaults.model)
        return {
          model: {
            selected:
              defaults.model === null ? null : { ref: defaults.model, name: entry?.info.name ?? defaults.model.id },
            level: defaults.level,
            levels: entry?.levels ?? [],
            routed: null,
          },
          permission: 'ask',
          codemodeDefault: yield* codemodeDefault(cwd, trusted),
        } satisfies ComposerDefaults
      })

      const writeFile = (file: string, value: unknown) =>
        fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(
          Effect.andThen(fs.writeFileString(`${file}.pier-tmp`, `${JSON.stringify(value, null, 2)}\n`)),
          Effect.andThen(fs.rename(`${file}.pier-tmp`, file)),
          Effect.mapError((cause) => new SettingsError({ message: `Could not write ${file}: ${cause.message}` })),
          Effect.andThen(SubscriptionRef.update(written, (count) => count + 1)),
        )

      const setDefaultModel = Effect.fn('Models.setDefaultModel')(function* (
        model: ModelRef | null,
        level: ThinkingLevel | null,
      ) {
        // Only the keys pier changes are touched; the rest of pi's settings are written back as they were.
        const text = yield* fs.readFileString(settingsFile).pipe(Effect.option)
        const current = Option.match(text, {
          onNone: () => Option.some({}),
          onSome: (value) => decodeObject(value),
        })
        if (Option.isNone(current)) return yield* new SettingsError({ message: `${settingsFile} is not a JSON object` })
        const kept = Object.fromEntries(
          Object.entries(current.value).filter(
            ([key]) => !['defaultProvider', 'defaultModel', 'defaultThinkingLevel'].includes(key),
          ),
        )
        yield* writeFile(settingsFile, {
          ...kept,
          ...(model === null ? {} : { defaultProvider: model.provider, defaultModel: model.id }),
          ...(level === null ? {} : { defaultThinkingLevel: level }),
        })
      })

      const updateAuto = (f: (config: AutoConfig) => AutoConfig) =>
        Effect.flatMap(autoConfig, (config) => writeFile(autoFile, f(config)))

      const credentialOf = (provider: string) =>
        readJson(decodeAuthFile, authFile).pipe(
          Effect.map((stored) =>
            JSON.stringify(Option.getOrNull(Option.map(stored, (file) => file[provider] ?? null))),
          ),
        )

      /** Completes once the stored credential of `provider` is no longer `before`, with the time it changed. */
      const signedIn = (provider: string, before: string) =>
        Stream.merge(Stream.tick('2 seconds'), watched(paths.agentDir, ['auth.json'])).pipe(
          Stream.mapEffect(() => credentialOf(provider)),
          Stream.filter((current) => current !== before && current !== 'null'),
          Stream.runHead,
          Effect.andThen(Clock.currentTimeMillis),
          Effect.timeoutOrElse({
            duration: '15 minutes',
            orElse: () =>
              Effect.fail(new PiError({ message: `Sign-in to ${provider} did not finish in the terminal` })),
          }),
          Effect.tap(() => SubscriptionRef.update(written, (count) => count + 1)),
        )

      const signIn = Effect.fn('Models.signIn')(function* (provider: string) {
        if (!/^[a-z0-9-]+$/.test(provider)) return yield* new PiError({ message: `${provider} is not a provider id` })
        const before = yield* credentialOf(provider)
        yield* openTerminal(`${shellQuote(paths.pi)} auth login ${provider}`).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )
        return yield* signedIn(provider, before)
      })

      return Models.of({
        catalog,
        settings,
        composerDefaults,
        codemodeDefault,
        setDefaultModel,
        setAutoRules: (rules) => updateAuto((config) => ({ ...config, rules })),
        setModelInAuto: (model, inAuto) =>
          updateAuto((config) => ({
            ...config,
            inAuto: inAuto
              ? config.inAuto.some((other) => sameRef(other, model))
                ? config.inAuto
                : [...config.inAuto, model]
              : config.inAuto.filter((other) => !sameRef(other, model)),
          })),
        signIn,
      })
    }),
  )
}

export type SettingsView = Omit<ModelSettings, 'lastRoute'> & { readonly route: LastRoute | null }

export const EMPTY_CATALOG: Catalog = new Map()

export function sameRef(a: ModelRef, b: ModelRef): boolean {
  return a.provider === b.provider && a.id === b.id
}

export const PiSettings = Schema.Struct({
  defaultProvider: Schema.optionalKey(Schema.String),
  defaultModel: Schema.optionalKey(Schema.String),
  defaultThinkingLevel: Schema.optionalKey(Schema.String),
  defaultTools: Schema.optionalKey(Schema.Array(Schema.String)),
  defaultProjectTrust: Schema.optionalKey(Schema.String),
})
export type PiSettings = typeof PiSettings.Type

export const decodePiSettings = Schema.decodeUnknownOption(Schema.fromJsonString(PiSettings))

/**
 * Only the kind of each stored credential and when it expires are decoded; the credentials themselves never reach the
 * host. A new sign-in shows as a new expiry.
 */
const AuthFile = Schema.Record(
  Schema.String,
  Schema.Struct({ type: Schema.String, expires: Schema.optionalKey(Schema.Number) }),
)
type AuthFile = typeof AuthFile.Type
const decodeAuthFile = Schema.decodeUnknownOption(Schema.fromJsonString(AuthFile))

const decodeModel = Schema.decodeUnknownOption(PiModel)
const decodeLevel = Schema.decodeUnknownOption(ThinkingLevelSchema)
const decodeObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
