import { randomUUID } from 'node:crypto'
import { createServer } from 'node:http'
import { NodeHttpServer } from '@effect/platform-node'
import type { BridgeCall, Bridge as BridgeView } from '@pier/protocol'
import { BridgeCall as BridgeCallSchema, ThreadId } from '@pier/protocol'
import {
  Clock,
  Config,
  Context,
  Data,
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
} from 'effect'
import { HttpServerRequest, HttpServerResponse } from 'effect/http'
import { ChildProcessSpawner } from 'effect/process'
import { spawnOf } from '../agents/definitions.ts'
import { loadAgents } from '../agents/load.ts'
import { run as runCommand } from '../command.ts'
import { Git } from '../Git.ts'
import { HostPaths } from '../HostPaths.ts'
import { Projects } from '../Projects.ts'
import { Sessions } from '../Sessions.ts'
import { mergeThreads, projectOf } from '../sidebar.ts'
import { Threads } from '../Threads.ts'
import type { LiveThread } from '../thread/live.ts'
import { pierVersion } from '../updates/version.ts'
import type { Source } from '../workflows/definitions.ts'
import { TRIGGERS_FILE, triggersOf, WORKFLOWS_DIR } from '../workflows/definitions.ts'
import { Registry } from '../workflows/Registry.ts'
import type { ToolName } from './tools.ts'
import {
  APPROVAL_META,
  ApprovalAnswer,
  BRIDGE_FILE,
  CALL_META,
  GROUPS,
  groupOf,
  inputSchemaOf,
  inputs,
  TOOLS,
} from './tools.ts'

/** The thread whose pi holds a session token, the folder it runs in, and pi's tool call making the request. */
type Caller = { readonly session: ThreadId; readonly cwd: string; readonly call: string | null }

/** A call's answer: `text` goes to the model, `summary` to the Recent calls list. */
type Outcome = { readonly text: string; readonly summary: string }

class ToolFailure extends Data.TaggedError('ToolFailure')<{ readonly message: string }> {}

type Handler = {
  /** Checks the arguments and says what the user is asked to approve. */
  readonly subject: (args: unknown, caller: Caller) => Effect.Effect<string, ToolFailure>
  readonly run: (args: unknown, caller: Caller) => Effect.Effect<Outcome, ToolFailure>
}

const CALLS_FILE = 'bridge-calls.json'
const CALLS_KEPT = 50

/**
 * The pier server: an MCP server on the loopback interface through which pi reads and continues threads, starts and
 * steers child threads, lists and creates triggers and notifies the user. pi's extension mints a token per session with
 * the key in `bridge.json`; the token says which thread calls, and a new session replaces its thread's token.
 */
export class Bridge extends Context.Service<
  Bridge,
  {
    readonly view: Stream.Stream<{ readonly bridge: BridgeView; readonly calls: readonly BridgeCall[] }>
  }
>()('pier/Bridge') {
  static readonly layer = Layer.effect(
    Bridge,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const paths = yield* HostPaths
      const threads = yield* Threads
      const sessions = yield* Sessions
      const registry = yield* Registry
      const projects = yield* Projects
      const git = yield* Git
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const agentServices = yield* Effect.context<FileSystem.FileSystem | Path.Path | HostPaths | Projects | Git>()
      const version = yield* pierVersion
      const port = yield* Config.Port('PIER_BRIDGE_PORT').pipe(Config.withDefault(4801))
      const key = randomUUID()
      const callsFile = path.join(paths.home, CALLS_FILE)

      const status = yield* SubscriptionRef.make<{ readonly url: string | null; readonly error: string | null }>({
        url: null,
        error: null,
      })
      const calls = yield* SubscriptionRef.make<readonly BridgeCall[]>(yield* loadCalls(callsFile))
      const tokens = yield* Ref.make<ReadonlyMap<string, Caller>>(new Map())
      const pending = yield* Ref.make<
        ReadonlyMap<
          string,
          { readonly token: string; readonly tool: ToolName; readonly args: string; readonly startedAt: number }
        >
      >(new Map())
      /** What Recent calls names each child thread by: its agent, or the start of its prompt. */
      const children = yield* Ref.make<ReadonlyMap<ThreadId, string>>(new Map())

      const failure = (message: string) => new ToolFailure({ message })

      const writeCalls = (value: readonly BridgeCall[]) =>
        fs.makeDirectory(paths.home, { recursive: true }).pipe(
          Effect.andThen(fs.writeFileString(`${callsFile}.tmp`, JSON.stringify(value))),
          Effect.andThen(fs.rename(`${callsFile}.tmp`, callsFile)),
          Effect.catchCause((cause) => Effect.logWarning(`Could not write ${callsFile}`, cause)),
        )
      yield* SubscriptionRef.changes(calls).pipe(
        Stream.drop(1),
        Stream.debounce('300 millis'),
        Stream.runForEach(writeCalls),
        Effect.forkScoped,
      )
      yield* Effect.addFinalizer(() => SubscriptionRef.get(calls).pipe(Effect.flatMap(writeCalls)))

      const startCall = Effect.fnUntraced(function* (caller: Caller, tool: ToolName, state: BridgeCall['state']) {
        const id = randomUUID()
        const thread = yield* titleOf(caller.session)
        const startedAt = yield* Clock.currentTimeMillis
        yield* SubscriptionRef.update(calls, (list) =>
          [{ id, thread, tool, ms: null, state, result: '' }, ...list].slice(0, CALLS_KEPT),
        )
        return { id, startedAt }
      })

      const endCall = Effect.fnUntraced(function* (
        call: { readonly id: string; readonly startedAt: number },
        state: BridgeCall['state'],
        result: string,
      ) {
        const now = yield* Clock.currentTimeMillis
        yield* SubscriptionRef.update(calls, (list) =>
          list.map((entry) =>
            entry.id === call.id
              ? {
                  ...entry,
                  state,
                  result,
                  ms: state === 'running' || state === 'waiting' ? null : now - call.startedAt,
                }
              : entry,
          ),
        )
      })

      const titleOf = Effect.fnUntraced(function* (id: ThreadId) {
        const live = yield* Stream.runHead(threads.live)
        const current = Option.flatMap(live, (map) => Option.fromNullishOr(map.get(id)?.title))
        if (Option.isSome(current)) return current.value
        return yield* sessions.find(id).pipe(
          Effect.map((info) => info.title),
          Effect.orElseSucceed(() => 'New thread'),
        )
      })

      const threadNamed = (id: string) =>
        Stream.runHead(threads.thread(ThreadId.make(id))).pipe(
          Effect.mapError(() => failure(`No thread has the id ${id}.`)),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(failure(`No thread has the id ${id}.`)),
              onSome: (thread) => Effect.succeed(thread),
            }),
          ),
        )

      const labelOf = Effect.fnUntraced(function* (thread: LiveThread) {
        const label = (yield* Ref.get(children)).get(thread.id)
        return label ?? (yield* titleOf(thread.id))
      })

      const projectOfFolder = Effect.fnUntraced(function* (cwd: string) {
        return projectOf(cwd, yield* git.layout(cwd))
      })

      const command = (name: string, args: readonly string[]) =>
        runCommand(name, args).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.mapError((cause) => failure(cause.message)),
        )

      const handlers: { readonly [K in ToolName]: Handler } = {
        'thread.list': handle(inputs['thread.list'], ({ query, limit }) =>
          Effect.gen(function* () {
            const index = Option.getOrElse(yield* Stream.runHead(sessions.index), () => new Map())
            const live = Option.getOrElse(yield* Stream.runHead(threads.live), () => new Map())
            const words = (query ?? '')
              .toLowerCase()
              .split(/\s+/)
              .filter((word) => word !== '')
            const found = mergeThreads(index, live)
              .filter((record) => words.every((word) => record.title.toLowerCase().includes(word)))
              .toSorted((a, b) => b.updatedAt - a.updatedAt)
              .slice(0, limit ?? 20)
              .map((record) => ({
                id: record.id,
                title: record.title,
                status: record.status,
                folder: record.cwd,
                updatedAt: new Date(record.updatedAt).toISOString(),
                parent: record.parentId,
              }))
            return { text: JSON.stringify(found, null, 2), summary: `Returned ${count(found.length, 'thread')}` }
          }),
        ),

        'thread.read': handle(inputs['thread.read'], ({ thread, turns }) =>
          Effect.gen(function* () {
            const found = yield* threadNamed(thread)
            const latest = found.turns.slice(-(turns ?? 3)).map((turn) => ({
              prompt: turn.prompt,
              answer: turn.answer,
              status: turn.status,
              ...(turn.error === null ? {} : { error: turn.error }),
            }))
            return {
              text: JSON.stringify({ title: yield* titleOf(found.id), running: found.running, turns: latest }, null, 2),
              summary: `Returned ${count(latest.length, 'turn')}`,
            }
          }),
        ),

        'thread.continue': handle(inputs['thread.continue'], ({ thread, message }) =>
          Effect.gen(function* () {
            const found = yield* threadNamed(thread)
            const delivery = found.running ? 'followUp' : 'prompt'
            yield* threads
              .send(found.id, message, [], delivery)
              .pipe(Effect.mapError((cause) => failure(cause.message)))
            return delivery === 'followUp'
              ? { text: 'Queued; the thread runs it when its current run ends.', summary: 'Queued a follow-up' }
              : { text: 'Sent; the thread is working on it.', summary: `Sent to ${yield* titleOf(found.id)}` }
          }),
        ),

        'agent.spawn': handle(inputs['agent.spawn'], (input, caller) =>
          Effect.gen(function* () {
            const definitions = yield* loadAgents(caller.cwd).pipe(Effect.provide(agentServices))
            const request = {
              prompt: input.prompt,
              agent: input.agent ?? null,
              name: input.name ?? null,
              model: input.model ?? null,
              worktree: input.worktree === true,
            }
            const spawn = spawnOf({ parent: caller.session, call: caller.call, request, definitions })
            if (Result.isFailure(spawn)) return yield* failure(spawn.failure)
            const id = yield* threads.spawn(spawn.success).pipe(Effect.mapError((cause) => failure(cause.message)))
            const label = spawn.success.link.name
            yield* Ref.update(children, (map) => new Map([...map, [id, label]]))
            return {
              text: JSON.stringify({ thread: id, agent: input.agent ?? null }),
              summary: `Started ${label}`,
            }
          }),
        ),

        'agent.wait': handle(inputs['agent.wait'], ({ thread, seconds }) =>
          Effect.gen(function* () {
            const found = yield* threadNamed(thread)
            const waited = seconds ?? 120
            const settled = yield* threads.thread(found.id).pipe(
              Stream.filter(isSettled),
              Stream.runHead,
              Effect.mapError(() => failure(`No thread has the id ${thread}.`)),
              Effect.timeoutOption(`${waited} seconds`),
              Effect.map(Option.flatten),
            )
            const label = yield* labelOf(found)
            if (Option.isNone(settled)) {
              return {
                text: `Still working after ${waited} seconds. Call agent.wait again to keep waiting.`,
                summary: `${label} still working`,
              }
            }
            const child = settled.value
            const last = child.turns.at(-1)
            if (child.asks.length > 0) {
              return {
                text: 'It waits for the user to answer a question in pier.',
                summary: `${label} needs you`,
              }
            }
            if (last?.status === 'done') {
              return {
                text: last.answer === '' ? 'It ended without an answer.' : last.answer,
                summary: `${label} returned`,
              }
            }
            return {
              text: `It ended with status ${last?.status ?? 'unknown'}${last?.error ? `: ${last.error}` : '.'}${last?.answer ? `\n\n${last.answer}` : ''}`,
              summary: `${label} ${last?.status === 'aborted' ? 'stopped' : 'failed'}`,
            }
          }),
        ),

        'agent.steer': handle(inputs['agent.steer'], ({ thread, message }) =>
          Effect.gen(function* () {
            const found = yield* threadNamed(thread)
            yield* threads
              .send(found.id, message, [], found.running ? 'steer' : 'prompt')
              .pipe(Effect.mapError((cause) => failure(cause.message)))
            return {
              text: found.running
                ? 'Delivered; it reads it before its next step.'
                : 'It was not working; sent as its next prompt.',
              summary: `Delivered to ${yield* labelOf(found)}`,
            }
          }),
        ),

        'trigger.list': handle(inputs['trigger.list'], ({ all }, caller) =>
          Effect.gen(function* () {
            const project = yield* projectOfFolder(caller.cwd)
            const definitions = yield* registry.current
            const listed = definitions.triggers
              .filter((trigger) => all === true || trigger.project === project)
              .map((trigger) => ({
                name: trigger.name,
                ...(all === true ? { project: trigger.project } : {}),
                on: sourceText(trigger.source),
                ...(trigger.action._tag === 'Prompt'
                  ? { prompt: trigger.action.text }
                  : { workflow: trigger.action.name }),
              }))
            const problems = definitions.problems
              .filter((problem) => all === true || problem.file.startsWith(`${project}/`))
              .map((problem) => `${problem.file}: ${problem.message}`)
            return {
              text: JSON.stringify(problems.length === 0 ? listed : { triggers: listed, problems }, null, 2),
              summary: `Returned ${count(listed.length, 'trigger')}`,
            }
          }),
        ),

        'trigger.create': handle(
          inputs['trigger.create'],
          (entry, caller) =>
            Effect.gen(function* () {
              const { file, raw } = yield* checkTrigger(entry, caller)
              yield* fs.makeDirectory(path.dirname(file), { recursive: true }).pipe(
                Effect.andThen(
                  fs.writeFileString(
                    file,
                    `${JSON.stringify({ ...raw.doc, triggers: [...raw.triggers, entry] }, null, 2)}\n`,
                  ),
                ),
                Effect.mapError((cause) => failure(`Could not write ${file}: ${cause.message}`)),
              )
              const trust = yield* projects.trustOf(path.dirname(path.dirname(file)))
              const loaded = trust === 'trusted' || trust === 'not-needed'
              return {
                text: `Added the trigger ${entry.name} to ${file}.${loaded ? '' : ' pier loads it once the user trusts this project.'}`,
                summary: 'Approved by you',
              }
            }),
          (entry, caller) =>
            Effect.map(
              checkTrigger(entry, caller),
              () =>
                `${entry.name}: ${sourceDefinitionText(entry.on)}, ${entry.workflow === undefined ? `prompt "${shortened(entry.prompt ?? '')}"` : `workflow ${entry.workflow}`}`,
            ),
        ),

        notify: handle(inputs.notify, ({ message, title }) =>
          Effect.gen(function* () {
            const output = yield* command('osascript', [
              '-e',
              'on run argv',
              '-e',
              'display notification (item 1 of argv) with title (item 2 of argv)',
              '-e',
              'end run',
              message,
              title ?? 'pier',
            ])
            if (output.code !== 0) return yield* failure(output.stderr.trim() || 'macOS did not show the notification.')
            return { text: 'Shown.', summary: 'Shown' }
          }),
        ),

        // The thread draws the view from the call's own arguments; the call only checks them.
        show: handle(inputs.show, (view) =>
          Effect.succeed({
            text: `Shown${view.where === 'preview' ? ' in the Preview tab' : ''}.`,
            summary: `Showed ${view.title ?? count(view.blocks.length, 'block')}`,
          }),
        ),
      }

      /** The project's triggers file, with the trigger added only if it is valid and its name is free. */
      const checkTrigger = Effect.fnUntraced(function* (
        entry: (typeof inputs)['trigger.create']['Type'],
        caller: Caller,
      ) {
        const project = yield* projectOfFolder(caller.cwd)
        const file = path.join(project, TRIGGERS_FILE)
        const text = yield* fs.readFileString(file).pipe(Effect.option)
        const raw = Option.match(text, {
          onNone: () => Option.some({ doc: {}, triggers: [] }),
          onSome: (value) => decodeTriggersDoc(value),
        })
        if (Option.isNone(raw)) return yield* failure(`${file} is not a triggers file; fix it before adding a trigger.`)
        const workflows = yield* fs.readDirectory(path.join(project, WORKFLOWS_DIR)).pipe(
          Effect.map((names) => new Set(names.filter((name) => name.endsWith('.ts')).map((name) => name.slice(0, -3)))),
          Effect.orElseSucceed(() => new Set<string>()),
        )
        const others = raw.value.triggers.flatMap((other) => Option.toArray(decodeTriggerEntry(other)))
        const { problems } = triggersOf(project, { triggers: [...others, entry] }, workflows, registry.timezone)
        const mine = problems.find(
          (problem) =>
            problem.message.startsWith(`${entry.name}:`) || problem.message === `Two triggers are named ${entry.name}`,
        )
        if (mine !== undefined) return yield* failure(mine.message)
        if ((entry.prompt === undefined) === (entry.workflow === undefined)) {
          return yield* failure('Give either prompt or workflow.')
        }
        return { file, raw: raw.value }
      })

      const call = Effect.fnUntraced(function* (params: unknown, session: Caller, token: string) {
        const decoded = decodeCallParams(params)
        if (Result.isFailure(decoded)) return yield* rpcError(-32602, 'tools/call needs a tool name')
        const caller: Caller = { ...session, call: decoded.success._meta?.[CALL_META] ?? null }
        const name = TOOLS.find((tool) => tool.name === decoded.success.name)?.name
        if (name === undefined) return yield* rpcError(-32602, `pier has no tool named ${decoded.success.name}`)
        const handler = handlers[name]
        const args = decoded.success.arguments ?? {}
        const asks = GROUPS.some((group) => group.asks.includes(name))
        const answer = decoded.success._meta?.[APPROVAL_META]

        if (asks && answer === undefined) {
          const subject = yield* Effect.result(handler.subject(args, caller))
          if (Result.isFailure(subject)) {
            yield* startCall(caller, name, 'running').pipe(
              Effect.flatMap((rejected) => endCall(rejected, 'failed', subject.failure.message)),
            )
            return errorResult(subject.failure.message)
          }
          const started = yield* startCall(caller, name, 'waiting')
          yield* Ref.update(
            pending,
            (map) =>
              new Map([
                ...map,
                [started.id, { token, tool: name, args: JSON.stringify(args), startedAt: started.startedAt }],
              ]),
          )
          return {
            ...errorResult(`pier asks the user before ${name} runs.`),
            _meta: { [APPROVAL_META]: { call: started.id, subject: subject.success } },
          }
        }

        let started: { readonly id: string; readonly startedAt: number }
        if (answer !== undefined) {
          const asked = (yield* Ref.get(pending)).get(answer.call)
          if (
            asked === undefined ||
            asked.token !== token ||
            asked.tool !== name ||
            asked.args !== JSON.stringify(args)
          ) {
            return errorResult('This approval is for another call.')
          }
          yield* Ref.update(pending, (map) => new Map([...map].filter(([id]) => id !== answer.call)))
          started = { id: answer.call, startedAt: asked.startedAt }
          if (answer.decision === 'denied') {
            yield* endCall(started, 'done', 'Denied by you')
            return errorResult('The user denied this in pier.')
          }
          yield* endCall(started, 'running', '')
        } else {
          started = yield* startCall(caller, name, 'running')
        }

        const outcome = yield* handler.run(args, caller).pipe(
          Effect.onInterrupt(() => endCall(started, 'failed', 'Stopped')),
          Effect.result,
        )
        if (Result.isFailure(outcome)) {
          yield* endCall(started, 'failed', outcome.failure.message)
          return errorResult(outcome.failure.message)
        }
        yield* endCall(started, 'done', outcome.success.summary)
        return { content: [{ type: 'text', text: outcome.success.text }], isError: false }
      })
      const dispatch = (method: string, params: unknown, caller: Caller, token: string) => {
        switch (method) {
          case 'initialize':
            return Effect.succeed({
              protocolVersion: '2025-06-18',
              capabilities: { tools: {} },
              serverInfo: { name: 'pier', version },
              instructions:
                'Tools of the pier app the user runs pi in: threads, child threads, triggers, notifications.',
            })
          case 'ping':
            return Effect.succeed({})
          case 'tools/list':
            return Effect.succeed({
              tools: TOOLS.map((tool) => ({
                name: tool.name,
                description: tool.description,
                inputSchema: inputSchemaOf(tool.name),
                annotations: { readOnlyHint: tool.readOnly },
                _meta: {
                  'pier/exposure': groupOf(tool)?.exposure ?? 'codemode',
                  'pier/asks': GROUPS.some((group) => group.asks.includes(tool.name)),
                },
              })),
            })
          case 'tools/call':
            return call(params, caller, token)
          default:
            return rpcError(-32601, `pier does not answer ${method}`)
        }
      }

      const app = Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest
        // Browsers send Origin; pi does not. Refusing it and other Hosts keeps web pages away from the server.
        if (request.headers.origin !== undefined || !LOOPBACK_HOST.test(request.headers.host ?? '')) {
          return HttpServerResponse.empty({ status: 403 })
        }
        if (request.method !== 'POST') return HttpServerResponse.empty({ status: 405 })
        const { pathname } = new URL(request.url, 'http://bridge')
        const bearer = request.headers.authorization?.replace(/^Bearer /, '') ?? ''

        if (pathname === '/session') {
          if (bearer !== key) return HttpServerResponse.empty({ status: 401 })
          const body = yield* HttpServerRequest.schemaBodyJson(SessionRequest).pipe(Effect.option)
          if (Option.isNone(body)) return HttpServerResponse.empty({ status: 400 })
          const caller: Caller = { session: ThreadId.make(body.value.session), cwd: body.value.cwd, call: null }
          const token = randomUUID()
          yield* Ref.update(
            tokens,
            (map) => new Map([...[...map].filter(([, other]) => other.session !== caller.session), [token, caller]]),
          )
          return HttpServerResponse.jsonUnsafe({ token })
        }

        if (pathname !== '/mcp') return HttpServerResponse.empty({ status: 404 })
        const caller = (yield* Ref.get(tokens)).get(bearer)
        if (caller === undefined) return HttpServerResponse.empty({ status: 401 })
        const body = yield* HttpServerRequest.schemaBodyJson(JsonRpcRequest).pipe(Effect.option)
        if (Option.isNone(body)) {
          return HttpServerResponse.jsonUnsafe(
            { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Not a JSON-RPC request' } },
            { status: 400 },
          )
        }
        const { id, method, params } = body.value
        if (id === undefined) return HttpServerResponse.empty({ status: 202 })
        const answer = yield* Effect.result(dispatch(method, params, caller, bearer))
        return HttpServerResponse.jsonUnsafe(
          Result.isSuccess(answer)
            ? { jsonrpc: '2.0', id, result: answer.success }
            : { jsonrpc: '2.0', id, error: { code: answer.failure.code, message: answer.failure.message } },
        )
      })

      const listen = (at: number) => NodeHttpServer.make(() => createServer(), { host: '127.0.0.1', port: at })
      // Another pier host may hold the port; any free one does, since pi reads the address from `bridge.json`.
      const server = yield* listen(port).pipe(
        Effect.catch(() => listen(0)),
        Effect.result,
      )
      if (Result.isFailure(server)) {
        yield* SubscriptionRef.set(status, { url: null, error: `pier could not listen: ${server.failure.message}` })
      } else {
        yield* server.success.serve(app)
        const address = server.success.address
        const url = `http://127.0.0.1:${address._tag === 'UnixPathAddress' ? port : address.port}/mcp`
        const file = path.join(paths.home, BRIDGE_FILE)
        const written = yield* fs
          .makeDirectory(paths.home, { recursive: true })
          .pipe(
            Effect.andThen(fs.writeFileString(file, JSON.stringify({ url, key }), { mode: 0o600 })),
            Effect.andThen(fs.chmod(file, 0o600)),
            Effect.result,
          )
        yield* SubscriptionRef.set(
          status,
          Result.isSuccess(written)
            ? { url, error: null }
            : { url, error: `pi cannot find the server: ${written.failure.message}` },
        )
      }

      return Bridge.of({
        view: Stream.zipLatestAll(SubscriptionRef.changes(status), SubscriptionRef.changes(calls)).pipe(
          Stream.map(([current, list]) => ({ bridge: { ...current, tools: GROUPS }, calls: list })),
        ),
      })
    }),
  )
}

class RpcFailure extends Data.TaggedError('RpcFailure')<{ readonly code: number; readonly message: string }> {}

const rpcError = (code: number, message: string) => Effect.fail(new RpcFailure({ code, message }))

const errorResult = (text: string) => ({ content: [{ type: 'text', text }], isError: true })

/** Decodes a tool's arguments before running it, so each handler sees its own input type. */
function handle<A>(
  schema: Schema.ConstraintDecoder<A>,
  run: (input: A, caller: Caller) => Effect.Effect<Outcome, ToolFailure>,
  subject: (input: A, caller: Caller) => Effect.Effect<string, ToolFailure> = () => Effect.succeed(''),
): Handler {
  const decode = (args: unknown) =>
    Result.mapError(
      Schema.decodeUnknownResult(schema)(args),
      (error) => new ToolFailure({ message: `The arguments do not fit: ${error.message}` }),
    )
  return {
    subject: (args, caller) =>
      Result.match(decode(args), { onFailure: Effect.fail, onSuccess: (input) => subject(input, caller) }),
    run: (args, caller) =>
      Result.match(decode(args), { onFailure: Effect.fail, onSuccess: (input) => run(input, caller) }),
  }
}

/** A child has ended its run, or waits for the user. */
function isSettled(thread: LiveThread): boolean {
  if (thread.asks.length > 0) return true
  const last = thread.turns.at(-1)
  return !thread.running && last !== undefined && last.status !== 'working'
}

function sourceText(source: Source): string {
  switch (source._tag) {
    case 'Cron':
      return `cron ${source.expression} (${source.timezone})`
    case 'Git':
      return 'git push'
    case 'Webhook':
      return `webhook ${source.name}`
    case 'File':
      return `file ${source.glob}`
    case 'Settled':
      return 'a thread settles'
    case 'Command':
      return `command /${source.name}`
  }
}

function sourceDefinitionText(on: (typeof inputs)['trigger.create']['Type']['on']): string {
  if ('cron' in on) return `cron ${on.cron}`
  if ('git' in on) return 'git push'
  if ('webhook' in on) return `webhook ${on.webhook}`
  if ('file' in on) return `file ${on.file}`
  if ('event' in on) return 'a thread settles'
  return `command /${on.command.replace(/^\//, '')}`
}

function count(n: number, noun: string): string {
  return `${n} ${noun}${n === 1 ? '' : 's'}`
}

function shortened(text: string): string {
  const line = text.trim().split('\n')[0] ?? ''
  return line.length > 40 ? `${line.slice(0, 39)}…` : line
}

const LOOPBACK_HOST = /^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/

const SessionRequest = Schema.Struct({ session: Schema.String, cwd: Schema.String })

const JsonRpcRequest = Schema.Struct({
  jsonrpc: Schema.Literal('2.0'),
  id: Schema.optionalKey(Schema.Union([Schema.String, Schema.Number, Schema.Null])),
  method: Schema.String,
  params: Schema.optionalKey(Schema.Unknown),
})

const decodeCallParams = Schema.decodeUnknownResult(
  Schema.Struct({
    name: Schema.String,
    arguments: Schema.optionalKey(Schema.Unknown),
    _meta: Schema.optionalKey(
      Schema.Struct({
        [APPROVAL_META]: Schema.optionalKey(ApprovalAnswer),
        [CALL_META]: Schema.optionalKey(Schema.String),
      }),
    ),
  }),
)

const decodeTriggerEntry = Schema.decodeUnknownOption(inputs['trigger.create'])

/** The triggers file as JSON, keeping its other keys and the entries pier does not understand. */
const decodeTriggersDoc = (text: string) =>
  Option.flatMap(decodeJsonObject(text), (doc) =>
    Option.map(doc.triggers === undefined ? Option.some([]) : decodeUnknowns(doc.triggers), (triggers) => ({
      doc,
      triggers,
    })),
  )
const decodeJsonObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))
const decodeUnknowns = Schema.decodeUnknownOption(Schema.Array(Schema.Unknown))

/** The calls of the previous host; the ones it left waiting or running ended with it. */
const loadCalls = (file: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file).pipe(Effect.option)
    const list = Option.getOrElse(Option.flatMap(text, decodeCalls), (): readonly BridgeCall[] => [])
    return list.map(
      (call): BridgeCall =>
        call.state === 'waiting' || call.state === 'running'
          ? { ...call, state: 'failed', result: 'pier stopped' }
          : call,
    )
  })

const decodeCalls = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(BridgeCallSchema)))
