import { spawn } from 'node:child_process'
import { openSync, realpathSync } from 'node:fs'
import { homedir } from 'node:os'
import { delimiter, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Effect, FileSystem, Option, Path, Schedule, Schema } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'

/** Where a host listens and the token it expects, as `host.json` announces it. */
export const Announcement = Schema.Struct({
  url: Schema.String,
  token: Schema.String,
  pid: Schema.Number,
  version: Schema.optional(Schema.String),
})
export type Announcement = typeof Announcement.Type

/**
 * How pier.app starts the host when none is running: the Node that runs pi and this launcher. `/pier` writes it, so the
 * app never needs the repository or pi's own layout.
 */
export const InstallRecord = Schema.Struct({ node: Schema.String, launch: Schema.String, version: Schema.String })

/** The host could not be started or did not answer. */
export class HostStartError extends Schema.TaggedError<HostStartError>()('HostStartError', {
  message: Schema.String,
}) {}

/** The files of the installed pier package this code runs from; every bundle sits in its `dist`. */
export type Layout = {
  readonly packageDir: string
  readonly version: string
  readonly host: string
  readonly worker: string
  readonly runner: string
  readonly kit: string
  readonly app: string
  readonly launch: string
}

/** The layout of the package whose `dist` holds the running bundle. */
export const packageLayout = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dist = path.dirname(fileURLToPath(import.meta.url))
  const packageDir = path.dirname(dist)
  const manifest = yield* fs.readFileString(path.join(packageDir, 'package.json')).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ version: Schema.String })))),
    Effect.mapError((cause) => new HostStartError({ message: `The pier package is incomplete: ${cause.message}` })),
  )
  return {
    packageDir,
    version: manifest.version,
    host: path.join(dist, 'host.mjs'),
    worker: path.join(dist, 'worker.js'),
    runner: path.join(dist, 'runner.mjs'),
    kit: path.join(dist, 'kit'),
    app: path.join(dist, 'app'),
    launch: path.join(dist, 'launch.mjs'),
  } satisfies Layout
})

/** pier's folder: `PIER_HOME`, or `~/.pier`. */
export function pierHome(): string {
  return process.env.PIER_HOME ?? `${homedir()}/.pier`
}

/**
 * Returns the running host when one answers, or starts one from this package, detached so it outlives pi and the
 * window. A host of another version is asked to stop once no thread is working; whoever needs a host next starts
 * this package's.
 */
export const ensureHost = Effect.fn('ensureHost')(function* (layout: Layout) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = pierHome()
  yield* fs.makeDirectory(home, { recursive: true })
  yield* fs.writeFileString(
    path.join(home, 'install.json'),
    JSON.stringify({ node: stableNode(), launch: layout.launch, version: layout.version }),
  )

  const running = yield* answering
  if (Option.isSome(running)) {
    if (running.value.version !== layout.version) yield* stopWhenIdle(running.value)
    return running.value
  }

  const log = openSync(path.join(home, 'host.log'), 'a')
  const child = yield* Effect.try({
    try: () =>
      spawn(process.execPath, [layout.host], {
        detached: true,
        stdio: ['ignore', log, log],
        env: {
          ...process.env,
          PIER_PACKAGE_DIR: layout.packageDir,
          PIER_APP_DIR: layout.app,
          PIER_EXTENSION: layout.worker,
          PIER_RUNNER: layout.runner,
          PIER_APP_KIT: layout.kit,
        },
      }),
    catch: (cause) => new HostStartError({ message: `Could not start the pier host: ${String(cause)}` }),
  })
  child.unref()
  const pid = child.pid ?? -1

  // A stale host.json stays until the new host replaces it, so only the announcement with the child's pid counts.
  return yield* answering.pipe(
    Effect.flatMap((found) =>
      Option.isSome(found) && found.value.pid === pid ? Effect.succeed(found.value) : Effect.fail('starting'),
    ),
    Effect.retry({ schedule: Schedule.spaced('200 millis'), times: 100 }),
    Effect.mapError(
      () => new HostStartError({ message: `The pier host did not start; see ${path.join(home, 'host.log')}` }),
    ),
  )
})

/** The host `host.json` announces, when it answers its health check. */
const answering = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const client = yield* HttpClient.HttpClient
  const text = yield* fs.readFileString(path.join(pierHome(), 'host.json')).pipe(Effect.option)
  const announcement = Option.flatMap(text, Schema.decodeUnknownOption(Schema.fromJsonString(Announcement)))
  if (Option.isNone(announcement)) return Option.none<Announcement>()
  const healthy = yield* client.get(new URL('/health', announcement.value.url).toString()).pipe(
    Effect.map((response) => response.status === 200),
    Effect.timeout('2 seconds'),
    Effect.orElseSucceed(() => false),
  )
  return healthy ? announcement : Option.none<Announcement>()
})

const stopWhenIdle = Effect.fn('stopWhenIdle')(function* (host: Announcement) {
  const client = yield* HttpClient.HttpClient
  yield* HttpClientRequest.post(new URL('/shutdown?when=idle', host.url).toString()).pipe(
    HttpClientRequest.bearerToken(host.token),
    client.execute,
    Effect.timeout('2 seconds'),
    Effect.ignore,
  )
})

/**
 * The Node running this code, by the PATH entry that leads to it when there is one: a package manager's versioned
 * path, such as Homebrew's Cellar, goes away when Node is upgraded, while the PATH entry follows it.
 */
function stableNode(): string {
  const running = realpathSync(process.execPath)
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    const candidate = join(dir, 'node')
    try {
      if (realpathSync(candidate) === running) return candidate
    } catch {
      // Not a Node on this PATH entry.
    }
  }
  return process.execPath
}
