import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { NodeHttpServer, NodeRuntime, NodeServices } from '@effect/platform-node'
import { HostRpcs, ThreadId } from '@pier/protocol'
import { Config, Context, Effect, FileSystem, Layer, Option, Path, Redacted, Schema } from 'effect'
import { FetchHttpClient, HttpRouter, HttpServerRequest, HttpServerResponse } from 'effect/http'
import { RpcSerialization, RpcServer } from 'effect/rpc'
import { AgentsHandlers } from './agents/handlers.ts'
import { AppsHandlers } from './apps/handlers.ts'
import { Git } from './Git.ts'
import { allowedNames, isWebhook, sameSite } from './guard.ts'
import { HostPaths } from './HostPaths.ts'
import { Handlers } from './handlers.ts'
import { InboxHandlers } from './inbox/handlers.ts'
import { Lifetime } from './Lifetime.ts'
import { Models } from './Models.ts'
import { McpHandlers } from './mcp/handlers.ts'
import { Projects } from './Projects.ts'
import { PackagesHandlers } from './packages/handlers.ts'
import { PreviewHandlers } from './preview/handlers.ts'
import { RemoteHandlers } from './remote/handlers.ts'
import { Sessions } from './Sessions.ts'
import { PierState } from './State.ts'
import { SearchHandlers } from './search/handlers.ts'
import { Threads } from './Threads.ts'
import { UpdatesHandlers } from './updates/handlers.ts'
import { pierVersion } from './updates/version.ts'
import { ViewsHandlers } from './views/handlers.ts'
import { WorkflowsHandlers } from './workflows/handlers.ts'
import { WorkflowRoutes } from './workflows/routes.ts'

/**
 * The RPC socket and the images of prompts, which need the host's token (in the query, since neither a WebSocket nor an
 * `<img>` can send headers), and the web build of the app.
 */
const Routes = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const settings = yield* HostSettings
    const threads = yield* Threads
    const lifetime = yield* Lifetime
    const rpc = yield* RpcServer.toHttpEffectWebsocket(HostRpcs)

    const authorized = Effect.map(HttpServerRequest.HttpServerRequest, (request) => {
      const token = new URL(request.url, 'http://host').searchParams.get('token')
      const bearer = request.headers.authorization?.replace(/^Bearer /, '')
      return [token, bearer].includes(Redacted.value(settings.token))
    })

    yield* router.add(
      'GET',
      '/rpc',
      Effect.gen(function* () {
        if (!(yield* authorized)) return HttpServerResponse.empty({ status: 401 })
        return yield* rpc
      }),
    )

    yield* router.add(
      'GET',
      '/attachments/*',
      Effect.gen(function* () {
        if (!(yield* authorized)) return HttpServerResponse.empty({ status: 401 })
        const request = yield* HttpServerRequest.HttpServerRequest
        const [threadId, key] = new URL(request.url, 'http://host').pathname.split('/').slice(2)
        if (threadId === undefined || key === undefined) return HttpServerResponse.empty({ status: 404 })
        const image = yield* threads.image(ThreadId.make(decodeURIComponent(threadId)), key)
        return Option.match(image, {
          onNone: () => HttpServerResponse.empty({ status: 404 }),
          onSome: ({ data, mimeType }) =>
            HttpServerResponse.uint8Array(data, {
              contentType: mimeType,
              headers: { 'cache-control': 'private, max-age=31536000, immutable' },
            }),
        })
      }),
    )

    yield* router.add('GET', '/health', HttpServerResponse.text('ok'))

    // The desktop shell's "Stop Host and Quit", and a launcher replacing a host of another version.
    yield* router.add(
      'POST',
      '/shutdown',
      Effect.gen(function* () {
        if (!(yield* authorized)) return HttpServerResponse.empty({ status: 401 })
        const request = yield* HttpServerRequest.HttpServerRequest
        const when = new URL(request.url, 'http://host').searchParams.get('when') === 'idle' ? 'idle' : 'now'
        yield* lifetime.stop(when)
        return HttpServerResponse.empty({ status: 202 })
      }),
    )

    yield* router.add(
      'GET',
      '*',
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const requested = path.resolve(settings.appDir, `.${new URL(request.url, 'http://host').pathname}`)
        const inside = requested.startsWith(`${settings.appDir}${path.sep}`)
        const isFile =
          inside &&
          (yield* fs.stat(requested).pipe(
            Effect.map((info) => info.type === 'File'),
            Effect.orElseSucceed(() => false),
          ))
        // The app routes on the client, so every other path gets its shell.
        return yield* HttpServerResponse.file(isFile ? requested : path.join(settings.appDir, 'index.html')).pipe(
          Effect.orElseSucceed(() =>
            HttpServerResponse.text('The app has not been built: run `bun run build:web`.', { status: 404 }),
          ),
        )
      }),
    )
  }),
)

/**
 * Turns away requests whose Host or Origin names another site, so a web page can't reach the host by rebinding its DNS
 * name to 127.0.0.1; the token check still applies after it. Webhooks come from other machines with their own secret.
 */
const SameSite = HttpRouter.middleware(
  Effect.gen(function* () {
    const allowed = allowedNames((yield* HostSettings).bind)
    return (httpEffect) =>
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        const { pathname } = new URL(request.url, 'http://host')
        if (isWebhook(pathname) || sameSite({ host: request.headers.host, origin: request.headers.origin }, allowed)) {
          return yield* httpEffect
        }
        return HttpServerResponse.empty({ status: 403 })
      })
  }),
  { global: true },
)

/**
 * Tells local windows and launchers where the host listens, its token and its version; readable only by the user. The
 * pid tells a host that answers from one that only left the file behind.
 */
const Announce = Layer.effectDiscard(
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const settings = yield* HostSettings
    const dir = (yield* HostPaths).home
    const file = path.join(dir, 'host.json')
    const url = `http://${settings.bind}:${settings.port}`
    const version = yield* pierVersion
    yield* fs.makeDirectory(dir, { recursive: true })
    yield* fs.writeFileString(
      file,
      JSON.stringify({ url, token: Redacted.value(settings.token), pid: process.pid, version }),
      { mode: 0o600 },
    )
    yield* fs.chmod(file, 0o600)
    yield* Effect.log(`pier host ${version} on ${url}`)
  }),
)

class HostSettings extends Context.Service<
  HostSettings,
  {
    readonly bind: string
    readonly port: number
    readonly token: Redacted.Redacted
    readonly appDir: string
  }
>()('pier/HostSettings') {
  static readonly layer = Layer.effect(
    HostSettings,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { home } = yield* HostPaths
      // A restarted host keeps its predecessor's token, so open windows reconnect without being handed a new one.
      const previous = yield* fs
        .readFileString(path.join(home, 'host.json'))
        .pipe(
          Effect.option,
          Effect.map(Option.flatMap(decodeAnnouncement)),
          Effect.map(Option.map((announcement) => announcement.token)),
        )
      return HostSettings.of(
        yield* Config.all({
          bind: Config.String('PIER_BIND').pipe(Config.withDefault('127.0.0.1')),
          port: Config.Port('PIER_PORT').pipe(Config.withDefault(4317)),
          token: Config.Redacted('PIER_TOKEN').pipe(
            Config.withDefault(Redacted.make(Option.getOrElse(previous, () => randomUUID()))),
          ),
          appDir: Config.String('PIER_APP_DIR').pipe(
            Config.withDefault(new URL('../../app/dist', import.meta.url).pathname.replace(/\/$/, '')),
          ),
        }),
      )
    }),
  )
}

const decodeAnnouncement = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Struct({ token: Schema.String })))

const Server = Layer.unwrap(
  Effect.gen(function* () {
    const { bind, port } = yield* HostSettings
    return NodeHttpServer.layer(createServer, { host: bind, port })
  }),
)

const Services = Lifetime.layer.pipe(
  Layer.provideMerge(Layer.mergeAll(Threads.layer, Models.layer, Projects.layer)),
  Layer.provideMerge(Layer.mergeAll(Sessions.layer, Git.layer, PierState.layer)),
  Layer.provideMerge(FetchHttpClient.layer),
)

/** The handlers of every RPC group; each area's layer brings its own services and needs only the shared ones. */
const AllHandlers = Layer.mergeAll(
  Handlers,
  SearchHandlers,
  InboxHandlers,
  PackagesHandlers,
  McpHandlers,
  WorkflowsHandlers,
  PreviewHandlers,
  UpdatesHandlers,
  RemoteHandlers,
  AgentsHandlers,
  ViewsHandlers,
  AppsHandlers,
)

const Main = HttpRouter.serve(Layer.mergeAll(Routes, Announce, SameSite, WorkflowRoutes)).pipe(
  Layer.provide(AllHandlers),
  Layer.provide(Services),
  Layer.provide(RpcSerialization.layerJson),
  Layer.provide(Server),
  Layer.provideMerge(HostSettings.layer),
  Layer.provideMerge(HostPaths.layer),
  Layer.provide(NodeServices.layer),
)

Layer.launch(Main).pipe(NodeRuntime.runMain)
