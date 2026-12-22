import type { McpExposure, McpServer, ServerCheck, ServerInput, ToolExposure } from '@pier/protocol'
import { McpError, ServerState } from '@pier/protocol'
import { Context, Effect, Layer, Option, Ref, Schema, Semaphore, Stream, SubscriptionRef } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import {
  descriptionOf,
  enabledOf,
  exposureOf,
  fromInput,
  toolExposureOf,
  transportOf,
  withExposure,
  withToolExposure,
} from './config.ts'
import { McpConfig } from './McpConfig.ts'

export type ServersView = {
  readonly servers: readonly McpServer[]
  readonly checking: boolean
}

/** The MCP servers in pi's `mcp.json`, with what pi finds when it connects to them; `pi mcp list` does the connecting. */
export class McpServers extends Context.Service<
  McpServers,
  {
    readonly view: Stream.Stream<ServersView, McpError>
    save(previous: string | null, input: ServerInput): Effect.Effect<void, McpError>
    remove(name: string): Effect.Effect<void, McpError>
    setExposure(name: string, exposure: McpExposure): Effect.Effect<void, McpError>
    setToolExposure(server: string, tool: string, exposure: ToolExposure): Effect.Effect<void, McpError>
    readonly check: Effect.Effect<void, McpError>
    signIn(name: string): Effect.Effect<void, McpError>
  }
>()('pier/McpServers') {
  static readonly layer = Layer.effect(
    McpServers,
    Effect.gen(function* () {
      const paths = yield* HostPaths
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const config = yield* McpConfig
      const scope = yield* Effect.scope
      const checks = yield* SubscriptionRef.make<{
        readonly checking: boolean
        readonly found: ReadonlyMap<string, Found>
      }>({ checking: false, found: new Map() })
      const started = yield* Ref.make(false)
      const checkLock = yield* Semaphore.make(1)
      const env = { PI_CODING_AGENT_DIR: paths.agentDir }

      const failure = (message: string) => new McpError({ message })
      const withSpawner = <A, E>(effect: Effect.Effect<A, E, ChildProcessSpawner.ChildProcessSpawner>) =>
        Effect.provideService(effect, ChildProcessSpawner.ChildProcessSpawner, spawner)

      // `pi mcp list` connects to every server, so it runs once at a time; it exits 1 when one of them fails, with the
      // list still on stdout.
      const check = checkLock.withPermits(1)(
        Effect.gen(function* () {
          yield* SubscriptionRef.update(checks, (current) => ({ ...current, checking: true }))
          const output = yield* withSpawner(run(paths.pi, ['mcp', 'list', '--json'], { cwd: paths.home, env })).pipe(
            Effect.mapError((cause) => failure(`Could not run pi: ${cause.message}`)),
          )
          const listed = decodeList(output.stdout)
          if (Option.isNone(listed)) {
            return yield* failure(lastLine(output.stderr) ?? 'pi mcp list answered with an unexpected shape')
          }
          yield* SubscriptionRef.update(checks, () => ({
            checking: false,
            found: new Map(
              listed.value.servers.map((server) => [
                server.name,
                {
                  state: Option.getOrElse(decodeState(server.state), () => 'failed' as const),
                  tools: server.tools ?? [],
                  error: server.error ?? null,
                },
              ]),
            ),
          }))
        }).pipe(Effect.ensuring(SubscriptionRef.update(checks, (current) => ({ ...current, checking: false })))),
      )

      // The first page to watch starts the first check.
      const start = Effect.gen(function* () {
        if (yield* Ref.getAndSet(started, true)) return
        yield* check.pipe(Effect.ignore, Effect.forkIn(scope))
      })

      const view = Stream.unwrap(
        Effect.as(
          start,
          Stream.zipLatestAll(
            config.changes.pipe(Stream.mapEffect(() => config.file)),
            SubscriptionRef.changes(checks),
          ).pipe(
            Stream.map(([file, checked]) => ({
              checking: checked.checking,
              servers: Object.entries(file.servers).map(([name, raw]): McpServer => {
                const found = checked.found.get(name)
                return {
                  name,
                  transport: transportOf(raw),
                  description: descriptionOf(raw),
                  enabled: enabledOf(raw),
                  exposure: exposureOf(raw),
                  check:
                    found === undefined
                      ? null
                      : ({
                          state: found.state,
                          tools: found.tools.map((tool) => ({ name: tool, exposure: toolExposureOf(raw, tool) })),
                          error: found.error,
                        } satisfies ServerCheck),
                }
              }),
            })),
          ),
        ),
      )

      const named = (name: string) =>
        Effect.flatMap(config.file, (file) =>
          name in file.servers ? Effect.void : Effect.fail(failure(`No MCP server is named ${name}`)),
        )

      const save = Effect.fn('McpServers.save')(function* (previous: string | null, input: ServerInput) {
        yield* config
          .modify((servers) => {
            const taken = input.name !== previous && input.name in servers
            if (taken) return [false, servers] as const
            // An edited server keeps its place in the file.
            const entries = Object.entries(servers)
            const next =
              previous !== null && previous in servers
                ? entries.map(([name, raw]) => (name === previous ? [input.name, fromInput(input, raw)] : [name, raw]))
                : [...entries, [input.name, fromInput(input, null)]]
            return [true, Object.fromEntries(next)] as const
          })
          .pipe(
            Effect.flatMap((saved) =>
              saved ? Effect.void : Effect.fail(failure(`An MCP server named ${input.name} already exists`)),
            ),
          )
        yield* check.pipe(Effect.ignore, Effect.forkIn(scope))
      })

      const remove = Effect.fn('McpServers.remove')(function* (name: string) {
        yield* named(name)
        yield* config.update((servers) => Object.fromEntries(Object.entries(servers).filter(([key]) => key !== name)))
      })

      const setExposure = Effect.fn('McpServers.setExposure')(function* (name: string, exposure: McpExposure) {
        yield* named(name)
        yield* config.update((servers) => ({ ...servers, [name]: withExposure(servers[name] ?? {}, exposure) }))
      })

      const setToolExposure = Effect.fn('McpServers.setToolExposure')(function* (
        server: string,
        tool: string,
        exposure: ToolExposure,
      ) {
        yield* named(server)
        yield* config.update((servers) => ({
          ...servers,
          [server]: withToolExposure(servers[server] ?? {}, tool, exposure),
        }))
      })

      const signIn = Effect.fn('McpServers.signIn')(function* (name: string) {
        yield* named(name)
        const command = [paths.pi, 'mcp', 'login', name].map(shellQuote).join(' ')
        const script = `tell application "Terminal"\n  activate\n  do script "${command.replaceAll('\\', '\\\\').replaceAll('"', '\\"')}"\nend tell`
        const output = yield* withSpawner(run('osascript', ['-e', script])).pipe(
          Effect.mapError((cause) => failure(`Could not open Terminal: ${cause.message}`)),
        )
        if (output.code !== 0) return yield* failure(lastLine(output.stderr) ?? 'Could not open Terminal')
      })

      return McpServers.of({ view, save, remove, setExposure, setToolExposure, check, signIn })
    }),
  )
}

type Found = { readonly state: ServerState; readonly tools: readonly string[]; readonly error: string | null }

function lastLine(text: string): string | null {
  return (
    text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .at(-1) ?? null
  )
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`
}

const decodeList = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      servers: Schema.Array(
        Schema.Struct({
          name: Schema.String,
          state: Schema.optionalKey(Schema.String),
          tools: Schema.optionalKey(Schema.Array(Schema.String)),
          error: Schema.optionalKey(Schema.String),
        }),
      ),
    }),
  ),
)

const decodeState = Schema.decodeUnknownOption(ServerState)
