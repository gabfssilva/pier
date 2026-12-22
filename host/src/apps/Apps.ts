import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { NodeHttpServer } from '@effect/platform-node'
import type { AppInfo, AppScope, AppsBoard, ProjectColor, ThreadId, View } from '@pier/protocol'
import { AppCall, AppError, AppId } from '@pier/protocol'
import {
  Config,
  Context,
  Effect,
  FileSystem,
  Layer,
  Option,
  Path,
  Ref,
  Result,
  Schema,
  Stream,
  SubscriptionRef,
  SynchronizedRef,
} from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import { makeAppApi } from './api.ts'
import { type Bundle, buildApp, failedBundle } from './build.ts'
import {
  decodeManifest,
  ENTRY_FILE,
  iconPng,
  isAppId,
  MANIFEST_FILE,
  pageHtml,
  serviceWorker,
  slugOf,
  viewAppFiles,
  webManifest,
} from './files.ts'
import { COMMON_HEADERS, PAGE_POLICY, type Route, routeOf, type Tailnet } from './serve.ts'
import { APP_CLI, serveApp, tailnetUrl, tailscaleBinary } from './tailscale.ts'

/** An app as the host holds it; `problem` replaces the page when its `app.json` can't be read. */
type Entry = { readonly info: AppInfo; readonly problem: string | null }

export type SavedView = {
  readonly threadId: ThreadId
  readonly threadTitle: string
  readonly color: ProjectColor
  readonly viewId: string
  readonly view: View
}

/**
 * The apps in pier's `apps` folder, each a folder pi can edit, and the server that builds and serves them. The server
 * listens on loopback on a port of its own, `PIER_APPS_PORT` or the host's port plus one, so apps never share an origin
 * with pier, and never see its token.
 */
export class Apps extends Context.Service<
  Apps,
  {
    /** The apps, then every change to them. */
    readonly board: Stream.Stream<AppsBoard>
    saveView(view: SavedView): Effect.Effect<AppId, AppError>
    openInEditor(id: AppId): Effect.Effect<void, AppError>
    /** Serves the app in the tailnet and answers its address there. */
    install(id: AppId): Effect.Effect<string, AppError>
  }
>()('pier/Apps') {
  static readonly layer = Layer.effect(
    Apps,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const dir = path.join((yield* HostPaths).home, 'apps')
      const tailnetFile = path.join(dir, 'tailnet.json')
      const api = yield* makeAppApi
      const entries = yield* SubscriptionRef.make<ReadonlyMap<string, Entry>>(new Map())
      const bundles = yield* SynchronizedRef.make<
        ReadonlyMap<string, { readonly version: string; readonly bundle: Bundle }>
      >(new Map())
      const tailnet = yield* Ref.make<Tailnet | null>(
        Option.getOrNull(Option.flatMap(yield* fs.readFileString(tailnetFile).pipe(Effect.option), decodeTailnet)),
      )
      const config = yield* Config.all({
        hostPort: Config.Port('PIER_PORT').pipe(Config.withDefault(4317)),
        appsPort: Config.option(Config.Port('PIER_APPS_PORT')),
        tailscale: Config.option(Config.String('PIER_TAILSCALE')),
      })
      const cli = tailscaleBinary(
        Option.getOrUndefined(config.tailscale),
        yield* fs.exists(APP_CLI).pipe(Effect.orElseSucceed(() => false)),
      )

      const describe = Effect.fnUntraced(function* (id: string) {
        const folder = path.join(dir, id)
        if ((yield* fs.stat(folder)).type !== 'Directory') return null
        const text = yield* fs.readFileString(path.join(folder, MANIFEST_FILE)).pipe(Effect.option)
        if (Option.isNone(text)) return null
        const files = (yield* fs.readDirectory(folder, { recursive: true })).filter(
          (name) => !name.split(path.sep).some((part) => part.startsWith('.') || part === 'node_modules'),
        )
        const stamps = yield* Effect.forEach(
          files,
          (name) =>
            fs.stat(path.join(folder, name)).pipe(
              Effect.map((info) =>
                info.type === 'File' ? `${name} ${info.size} ${Option.getOrElse(info.mtime, () => 0).valueOf()}` : '',
              ),
              Effect.orElseSucceed(() => ''),
            ),
          { concurrency: 16 },
        )
        const version = createHash('sha1').update(stamps.toSorted().join('\n')).digest('hex').slice(0, 12)
        const born = Option.getOrElse(
          Option.map((yield* fs.stat(folder)).birthtime, (date) => date.valueOf()),
          () => 0,
        )
        const manifest = Option.getOrNull(decodeManifest(text.value))
        const entry: Entry = {
          info: {
            id: AppId.make(id),
            name: manifest?.name ?? id,
            color: manifest?.color ?? 'coral',
            from: manifest?.from ?? null,
            scopes: manifest?.scopes ?? [],
            folder,
            version,
            createdAt: manifest?.createdAt ?? born,
          },
          problem: manifest === null ? 'It needs a name and a colour: coral, blue, amber, teal or violet.' : null,
        }
        return entry
      })

      const scan = Effect.gen(function* () {
        const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): readonly string[] => []))
        const found = yield* Effect.forEach(
          names.filter(isAppId),
          (id) => describe(id).pipe(Effect.orElseSucceed(() => null)),
          { concurrency: 8 },
        )
        yield* SubscriptionRef.set(
          entries,
          new Map(found.flatMap((entry) => (entry === null ? [] : [[entry.info.id, entry] as const]))),
        )
      })

      yield* fs.makeDirectory(dir, { recursive: true }).pipe(Effect.ignore)
      yield* scan
      yield* fs.watch(dir, { recursive: true }).pipe(
        Stream.debounce('200 millis'),
        Stream.runForEach(() => scan),
        Effect.catchCause((cause) => Effect.logWarning('Stopped watching apps', cause)),
        Effect.forkScoped,
      )

      const bundleOf = (entry: Entry) =>
        SynchronizedRef.modifyEffect(bundles, (cache) => {
          const hit = cache.get(entry.info.id)
          if (hit !== undefined && hit.version === entry.info.version)
            return Effect.succeed([hit.bundle, cache] as const)
          const built =
            entry.problem === null
              ? buildApp(entry.info.folder)
              : Effect.succeed(failedBundle(entry.problem, `${MANIFEST_FILE} is not valid`))
          return Effect.map(
            built,
            (bundle) => [bundle, new Map(cache).set(entry.info.id, { version: entry.info.version, bundle })] as const,
          )
        })

      const answer = (request: HttpServerRequest.HttpServerRequest, route: Route, scopes: readonly AppScope[]) =>
        Effect.gen(function* () {
          // Every app has its own origin, so a page of another app, or of any site, can't call with this app's scopes.
          if (request.headers.origin !== route.origin) {
            return json({ ok: false, error: 'Only the app’s own page may call its API.' }, 403)
          }
          const call = Option.getOrNull(decodeCall(yield* request.text))
          if (call === null) return json({ ok: false, error: 'This is not a call of the app API.' }, 400)
          const result = yield* Effect.result(api(call, scopes))
          return Result.match(result, {
            onSuccess: (value) => json({ ok: true, result: value }, 200),
            onFailure: (error) => json({ ok: false, error: error.message }, 200),
          })
        }).pipe(
          Effect.catchTag('HttpServerError', () => Effect.succeed(json({ ok: false, error: 'Bad request.' }, 400))),
        )

      const respond = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { pathname } = new URL(request.url, 'http://apps')
        const route = routeOf(request.headers.host ?? '', pathname, yield* Ref.get(tailnet))
        if (route === null) return HttpServerResponse.empty({ status: 403 })
        const entry = (yield* SubscriptionRef.get(entries)).get(route.id)
        if (entry === undefined)
          return HttpServerResponse.text('There is no app here.', { status: 404, headers: COMMON_HEADERS })
        const { info } = entry
        if (route.file === '/api') {
          if (request.method !== 'POST') return HttpServerResponse.empty({ status: 405 })
          return yield* answer(request, route, info.scopes)
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') return HttpServerResponse.empty({ status: 405 })
        switch (route.file) {
          case '/':
          case '/index.html':
            return file(pageHtml(info.name, info.color, info.version), 'text/html; charset=utf-8', {
              'content-security-policy': PAGE_POLICY,
            })
          case '/app.js':
            return file((yield* bundleOf(entry)).js, 'text/javascript; charset=utf-8')
          case '/app.css':
            return file((yield* bundleOf(entry)).css, 'text/css; charset=utf-8')
          case '/manifest.webmanifest':
            return file(webManifest(info.name, info.color), 'application/manifest+json')
          case '/sw.js':
            return file(serviceWorker(info.version), 'text/javascript; charset=utf-8')
          case '/icon-192.png':
            return HttpServerResponse.uint8Array(iconPng(info.color, 192), {
              contentType: 'image/png',
              headers: COMMON_HEADERS,
            })
          case '/icon-512.png':
            return HttpServerResponse.uint8Array(iconPng(info.color, 512), {
              contentType: 'image/png',
              headers: COMMON_HEADERS,
            })
          default:
            return HttpServerResponse.text('Not found.', { status: 404, headers: COMMON_HEADERS })
        }
      })

      const listen = (port: number) => NodeHttpServer.make(() => createServer(), { host: '127.0.0.1', port })
      const preferred = Option.getOrElse(config.appsPort, () => config.hostPort + 1)
      const server = yield* listen(preferred).pipe(
        Effect.tapError(() => Effect.logWarning(`Port ${preferred} is taken; apps get another port`)),
        Effect.catch(() => listen(0)),
        Effect.result,
      )
      const started = Result.match(server, {
        onSuccess: (server) => ({ server, port: 'port' in server.address ? server.address.port : null, error: null }),
        onFailure: (error) => ({ server: null, port: null, error: `Apps could not start: ${error.message}` }),
      })
      if (started.server !== null) yield* started.server.serve(respond)

      const find = Effect.fnUntraced(function* (id: AppId) {
        const entry = (yield* SubscriptionRef.get(entries)).get(id)
        if (entry === undefined) return yield* new AppError({ message: 'This app is no longer in pier’s apps folder.' })
        return entry
      })

      const saveView = Effect.fn('Apps.saveView')(function* (saved: SavedView) {
        const names = yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): readonly string[] => []))
        const id = slugOf(saved.view.title ?? 'View', new Set(names))
        const folder = path.join(dir, id)
        const files = viewAppFiles({
          name: saved.view.title ?? 'View',
          color: saved.color,
          thread: saved.threadId,
          threadTitle: saved.threadTitle,
          viewId: saved.viewId,
          view: saved.view,
          createdAt: Date.now(),
        })
        yield* fs.makeDirectory(folder, { recursive: true }).pipe(
          Effect.andThen(
            Effect.forEach(Object.entries(files), ([name, content]) =>
              fs.writeFileString(path.join(folder, name), content),
            ),
          ),
          Effect.mapError((error) => new AppError({ message: `Could not save the app: ${error.message}` })),
        )
        yield* scan
        return AppId.make(id)
      })

      const openInEditor = Effect.fn('Apps.openInEditor')(function* (id: AppId) {
        const entry = yield* find(id)
        // `.tsx` is not a text type to Launch Services, so the file opens in the default text editor instead.
        const output = yield* run('open', ['-t', path.join(entry.info.folder, ENTRY_FILE)]).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((error) => new AppError({ message: error.message })),
        )
        if (output.code !== 0)
          return yield* new AppError({ message: output.stderr.trim() || 'Could not open the app.' })
      })

      const install = Effect.fn('Apps.install')(function* (id: AppId) {
        yield* find(id)
        if (started.port === null) return yield* new AppError({ message: started.error ?? 'Apps are not served.' })
        const next = yield* serveApp(cli, id, started.port, yield* Ref.get(tailnet)).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )
        yield* Ref.set(tailnet, next)
        yield* fs
          .writeFileString(tailnetFile, `${JSON.stringify(next, null, 2)}\n`)
          .pipe(Effect.catch((error) => Effect.logWarning(`Could not write ${tailnetFile}`, error)))
        return tailnetUrl(next.dnsName, next.ports[id] ?? 0)
      })

      return Apps.of({
        board: SubscriptionRef.changes(entries).pipe(
          Stream.map(
            (current): AppsBoard => ({
              apps: [...current.values()].map((entry) => entry.info).toSorted((a, b) => a.createdAt - b.createdAt),
              port: started.port,
              error: started.error,
            }),
          ),
        ),
        saveView,
        openInEditor,
        install,
      })
    }),
  )
}

function file(body: string, contentType: string, headers: Readonly<Record<string, string>> = {}) {
  return HttpServerResponse.text(body, { contentType, headers: { ...COMMON_HEADERS, ...headers } })
}

function json(body: unknown, status: number) {
  return HttpServerResponse.text(JSON.stringify(body), {
    status,
    contentType: 'application/json',
    headers: COMMON_HEADERS,
  })
}

const decodeCall = Schema.decodeUnknownOption(Schema.fromJsonString(AppCall))

const decodeTailnet = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ dnsName: Schema.String, ports: Schema.Record(Schema.String, Schema.Number) })),
)
