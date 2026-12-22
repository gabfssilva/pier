import { McpError } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Semaphore, Stream, SubscriptionRef } from 'effect'
import { HostPaths } from '../HostPaths.ts'
import type { McpFile, RawServer } from './config.ts'
import { EMPTY_MCP_FILE, parseMcpFile, renderMcpFile } from './config.ts'

type Servers = Readonly<Record<string, RawServer>>

/** pi's `mcp.json` in the agent folder, which Settings · MCP edits and plugin imports add servers to. */
export class McpConfig extends Context.Service<
  McpConfig,
  {
    readonly file: Effect.Effect<McpFile, McpError>
    /** Rewrites the servers; the file's other keys stay as they were. */
    update(f: (servers: Servers) => Servers): Effect.Effect<void, McpError>
    /** Rewrites the servers like `update`, and returns what `f` computed from them. */
    modify<A>(f: (servers: Servers) => readonly [A, Servers]): Effect.Effect<A, McpError>
    /** Emits once, then after every change to the file, pier's own or another program's. */
    readonly changes: Stream.Stream<void>
  }
>()('pier/McpConfig') {
  static readonly layer = Layer.effect(
    McpConfig,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const file = path.join(paths.agentDir, 'mcp.json')
      const lock = yield* Semaphore.make(1)
      const written = yield* SubscriptionRef.make(0)

      const read = Effect.gen(function* () {
        const text = yield* fs.readFileString(file).pipe(Effect.option)
        if (Option.isNone(text)) return EMPTY_MCP_FILE
        return yield* Option.match(parseMcpFile(text.value), {
          onNone: () => Effect.fail(new McpError({ message: `${file} is not a JSON object` })),
          onSome: Effect.succeed,
        })
      })

      const modify = <A>(f: (servers: Servers) => readonly [A, Servers]) =>
        Effect.gen(function* () {
          const result = yield* lock.withPermits(1)(
            Effect.gen(function* () {
              const current = yield* read
              const [value, servers] = f(current.servers)
              yield* fs.makeDirectory(paths.agentDir, { recursive: true }).pipe(
                Effect.andThen(fs.writeFileString(`${file}.pier-tmp`, renderMcpFile(current, servers))),
                Effect.andThen(fs.rename(`${file}.pier-tmp`, file)),
                Effect.mapError((cause) => new McpError({ message: `Could not write ${file}: ${cause.message}` })),
              )
              return value
            }),
          )
          yield* SubscriptionRef.update(written, (count) => count + 1)
          return result
        })

      const watched = fs.watch(paths.agentDir).pipe(
        Stream.filter((event) => path.basename(event.path) === 'mcp.json'),
        Stream.catchCause(() => Stream.empty),
      )

      return McpConfig.of({
        file: read,
        update: (f) => modify((servers) => [undefined, f(servers)] as const),
        modify,
        changes: Stream.merge(SubscriptionRef.changes(written), watched).pipe(
          Stream.debounce('150 millis'),
          Stream.map(() => undefined),
        ),
      })
    }),
  )
}
