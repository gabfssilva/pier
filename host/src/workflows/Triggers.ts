import { randomBytes, randomUUID } from 'node:crypto'
import type { MissedRuns, ThreadId, ThreadStatus, TriggerRun, WorkflowRunId, Workspace } from '@pier/protocol'
import { InboxError, TriggerId, WorkflowError, WorkflowId } from '@pier/protocol'
import { Clock, Context, Effect, FiberMap, FileSystem, Glob, Layer, Option, Path, Ref, Schema, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run as runCommand } from '../command.ts'
import { HostPaths } from '../HostPaths.ts'
import { Inbox } from '../inbox/Inbox.ts'
import { colorOf, nameOf } from '../sidebar.ts'
import { Threads } from '../Threads.ts'
import type { Sleep } from './cron.ts'
import { decideCron, dueBetween, MISSED_KEPT, missedReason, sysctlTime } from './cron.ts'
import type { Action, TriggerDefinition } from './definitions.ts'
import type { Push } from './events.ts'
import {
  forwardedHeaders,
  hookPath,
  originOf,
  PUSH_REFLOG,
  parseRefs,
  promptFor,
  promptOverBudget,
  remoteRefsMoved,
  signatureValid,
  within,
} from './events.ts'
import type { Definitions } from './Registry.ts'
import { Registry } from './Registry.ts'
import { INBOX_SOURCE, Runs, workflowKey } from './Runs.ts'
import { HOST_STOPPED } from './run.ts'
import type { TriggerState } from './Store.ts'
import { HISTORY_KEPT, WorkflowStore } from './Store.ts'
import type { WorkflowEvent } from './wire.ts'
import { COMMANDS_FILE, CommandList } from './wire.ts'

/** What a slash command typed in a thread did. */
export type CommandResult = 'started' | 'paused' | 'unknown'

const TICK = '15 seconds'
const PREVIOUS_RUN_WORKING = 'Previous run still working'

/** Triggers: when their events come, they run a prompt in a new thread or a workflow. */
export class Triggers extends Context.Service<
  Triggers,
  {
    /** Run now: the trigger runs as if its event came, whatever its loop guard says. */
    run(id: TriggerId): Effect.Effect<void, WorkflowError>
    runWorkflow(id: WorkflowId): Effect.Effect<WorkflowRunId, WorkflowError>
    setEnabled(id: TriggerId, enabled: boolean): Effect.Effect<void, WorkflowError>
    setMissedRuns(id: TriggerId, policy: MissedRuns): Effect.Effect<void, WorkflowError>
    setLoopGuard(id: TriggerId, enabled: boolean): Effect.Effect<void, WorkflowError>
    /** A webhook delivery; the HTTP status to answer it with. */
    webhook(
      secret: string,
      name: string,
      body: Uint8Array,
      headers: Readonly<Record<string, string | undefined>>,
    ): Effect.Effect<number>
    command(name: string, args: string, cwd: string, threadId: ThreadId | null): Effect.Effect<CommandResult>
  }
>()('pier/workflows/Triggers') {
  static readonly layer = Layer.effect(
    Triggers,
    Effect.gen(function* () {
      const registry = yield* Registry
      const runs = yield* Runs
      const store = yield* WorkflowStore
      const threads = yield* Threads
      const inbox = yield* Inbox
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { home } = yield* HostPaths
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const scope = yield* Effect.scope
      const hostStartedAt = yield* Clock.currentTimeMillis
      const lastTick = yield* Ref.make(store.loaded.aliveAt ?? hostStartedAt)

      const command = (name: string, args: readonly string[], cwd: string) =>
        runCommand(name, args, { cwd }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner))

      // Trigger runs the host was running when it stopped end here, as workflow runs do; a workflow's run reports itself.
      const loaded = yield* store.get
      yield* Effect.gen(function* () {
        const definitions = yield* registry.current
        for (const trigger of definitions.triggers) {
          const run = loaded.triggers[trigger.id]?.runs.find(
            (candidate) =>
              candidate.runId === null && (candidate.status === 'running' || candidate.status === 'needs-you'),
          )
          if (run === undefined) continue
          yield* inbox.publish(INBOX_SOURCE, {
            key: triggerKey(trigger.id, 'failed'),
            status: 'failed',
            title: `${trigger.name} failed`,
            detail: HOST_STOPPED,
            project: trigger.project,
            threadId: run.threadId,
            action: 'retry',
            at: hostStartedAt,
          })
        }
      }).pipe(Effect.forkIn(scope))
      yield* store.update((data) => ({
        ...data,
        triggers: mapValues(data.triggers, (state) => ({
          ...state,
          runs: state.runs.map((run) =>
            run.status === 'running' || run.status === 'needs-you'
              ? { ...run, status: 'failed', endedAt: hostStartedAt, reason: HOST_STOPPED }
              : run,
          ),
        })),
      }))

      const updateTrigger = (id: TriggerId, f: (state: TriggerState) => TriggerState) =>
        store.update((data) => {
          const state = data.triggers[id]
          return state === undefined ? data : { ...data, triggers: { ...data.triggers, [id]: f(state) } }
        })
      // Newest first by when each was due: missed times are found after the runs that came since.
      const addRun = (id: TriggerId, run: TriggerRun) =>
        updateTrigger(id, (state) => ({
          ...state,
          runs: [run, ...state.runs].toSorted((a, b) => b.at - a.at).slice(0, HISTORY_KEPT),
        }))
      const changeRun = (id: TriggerId, runId: string, f: (run: TriggerRun) => TriggerRun) =>
        updateTrigger(id, (state) => ({ ...state, runs: state.runs.map((run) => (run.id === runId ? f(run) : run)) }))

      const definitionOf = Effect.fnUntraced(function* (id: TriggerId) {
        const trigger = (yield* registry.current).triggers.find((candidate) => candidate.id === id)
        if (trigger === undefined) return yield* new WorkflowError({ message: 'This trigger is no longer defined.' })
        return trigger
      })

      /** A prompt run: a new thread, stopped when it goes past the trigger's budget. */
      const promptRun = Effect.fnUntraced(function* (
        trigger: TriggerDefinition,
        action: Extract<Action, { readonly _tag: 'Prompt' }>,
        event: WorkflowEvent,
        cwd: string,
        runId: string,
      ) {
        const threadId = yield* runs.startThread(
          {
            cwd,
            text: promptFor(action.text, event),
            attachments: [],
            placement: { _tag: 'Local', branch: null },
            model: action.model,
            level: action.level,
            permission: action.permission,
            codemode: 'default',
          },
          trigger.name,
        )
        yield* changeRun(trigger.id, runId, (run) => ({ ...run, threadId }))
        const stopped = yield* Ref.make<string | null>(null)
        const stop = (over: string) =>
          Effect.gen(function* () {
            if ((yield* Ref.getAndSet(stopped, `Stopped at its budget: ${over}`)) !== null) return
            yield* threads.stop(threadId).pipe(Effect.ignore)
          })
        const { minutes } = trigger.budget
        if (minutes !== null) {
          yield* Effect.sleep(`${minutes} minutes`).pipe(Effect.andThen(stop(`${minutes} min`)), Effect.forkScoped)
        }
        const end = yield* runs.follow(threadId, (thread) =>
          Effect.gen(function* () {
            yield* changeRun(trigger.id, runId, (run) => ({
              ...run,
              status: thread.asks.length > 0 ? 'needs-you' : 'running',
            }))
            const stops = (thread.current?.parts ?? []).flatMap((part) =>
              part._tag === 'Assistant' ? [part.message.stopReason] : [],
            )
            const over = promptOverBudget(trigger.budget, stops, thread.usage.input + thread.usage.output)
            if (over !== null && thread.running) yield* stop(over)
          }),
        )
        return (yield* Ref.get(stopped)) ?? end.error
      }, Effect.scoped)

      const workflowRun = Effect.fnUntraced(function* (
        trigger: TriggerDefinition,
        action: Extract<Action, { readonly _tag: 'Workflow' }>,
        event: WorkflowEvent,
        cwd: string,
        runId: string,
      ) {
        const definitions = yield* registry.current
        const workflow = definitions.workflows.get(action.id)
        if (workflow === undefined) {
          return yield* new WorkflowError({ message: `${action.name} is no longer in .pi/workflows` })
        }
        const source = trigger.source
        const started = yield* runs.start(workflow, {
          workspace: workspaceOf(definitions, cwd),
          cwd,
          origin: originOf(
            event,
            source._tag === 'Webhook' ? hookPath('[secret]', source.name) : null,
            source._tag === 'File' ? source.glob : null,
          ),
          event,
        })
        yield* changeRun(trigger.id, runId, (run) => ({ ...run, runId: started.id }))
        const last = yield* started.ended
        return last.status === 'failed' ? (last.error ?? 'The run failed') : null
      })

      /** Runs the trigger's action; its run is recorded first, and its end when it comes. */
      const fire = Effect.fnUntraced(function* (
        trigger: TriggerDefinition,
        event: WorkflowEvent,
        options: { readonly at: number; readonly cwd: string | null; readonly manual: boolean },
      ) {
        const state = (yield* store.get).triggers[trigger.id]
        if (state === undefined) return
        const now = yield* Clock.currentTimeMillis
        if (!options.manual && (state.loopGuard ?? trigger.loopGuard) && busy(state)) {
          // A missed schedule shows in the history; an event that comes during a run is dropped, as the guard says.
          if (event._tag !== 'Cron') return
          return yield* addRun(trigger.id, {
            id: randomUUID(),
            at: options.at,
            startedAt: null,
            endedAt: now,
            status: 'skipped',
            reason: PREVIOUS_RUN_WORKING,
            threadId: null,
            runId: null,
          })
        }
        const runId = randomUUID()
        yield* addRun(trigger.id, {
          id: runId,
          at: options.at,
          startedAt: now,
          endedAt: null,
          status: 'running',
          reason: null,
          threadId: null,
          runId: null,
        })
        const cwd = options.cwd ?? trigger.project
        const action = trigger.action
        const perform =
          action._tag === 'Prompt'
            ? promptRun(trigger, action, event, cwd, runId)
            : workflowRun(trigger, action, event, cwd, runId)
        yield* perform.pipe(
          Effect.result,
          Effect.flatMap((result) =>
            Effect.gen(function* () {
              const at = yield* Clock.currentTimeMillis
              const error = result._tag === 'Failure' ? result.failure.message : result.success
              yield* changeRun(trigger.id, runId, (run) => ({
                ...run,
                endedAt: at,
                status: error === null ? 'done' : 'failed',
                reason: error,
              }))
              // A workflow run that failed is in the Inbox already, from the run itself.
              const reported = result._tag === 'Success' && action._tag === 'Workflow'
              if (error === null || reported) return
              const run = (yield* store.get).triggers[trigger.id]?.runs.find((candidate) => candidate.id === runId)
              yield* inbox.publish(INBOX_SOURCE, {
                key: triggerKey(trigger.id, 'failed'),
                status: 'failed',
                title: `${trigger.name} failed`,
                detail: error,
                project: cwd,
                threadId: run?.threadId ?? null,
                action: 'retry',
                at,
              })
            }),
          ),
          Effect.forkIn(scope),
        )
      })

      const run = Effect.fn('Triggers.run')(function* (id: TriggerId) {
        const trigger = yield* definitionOf(id)
        const now = yield* Clock.currentTimeMillis
        yield* fire(trigger, { _tag: 'Manual' }, { at: now, cwd: null, manual: true })
      })

      const runWorkflow = Effect.fn('Triggers.runWorkflow')(function* (id: WorkflowId) {
        const definitions = yield* registry.current
        const workflow = definitions.workflows.get(id)
        if (workflow === undefined) {
          return yield* new WorkflowError({ message: 'This workflow is no longer in .pi/workflows.' })
        }
        const event: WorkflowEvent = { _tag: 'Manual' }
        const started = yield* runs.start(workflow, {
          workspace: workspaceOf(definitions, workflow.project),
          cwd: workflow.project,
          origin: originOf(event, null, null),
          event,
        })
        return started.id
      })

      const setting = (f: (state: TriggerState, now: number) => TriggerState) =>
        Effect.fnUntraced(function* (id: TriggerId) {
          yield* definitionOf(id)
          const now = yield* Clock.currentTimeMillis
          yield* updateTrigger(id, (state) => f(state, now))
        })

      // Missed runs: times due while the host was down or the Mac slept, found at the first tick after.
      const lastSleep = Effect.gen(function* () {
        const output = yield* command('sysctl', ['-n', 'kern.sleeptime', 'kern.waketime'], home)
        const [slept = null, woke = null] = output.stdout.split('\n').map(sysctlTime)
        return slept !== null && woke !== null && woke > slept
          ? Option.some<Sleep>({ from: slept, to: woke })
          : Option.none<Sleep>()
      }).pipe(Effect.orElseSucceed(() => Option.none<Sleep>()))

      const tick = Effect.gen(function* () {
        const definitions = yield* registry.current
        const now = yield* Clock.currentTimeMillis
        const from = yield* Ref.get(lastTick)
        const data = yield* store.get
        for (const trigger of definitions.triggers) {
          const source = trigger.source
          const state = data.triggers[trigger.id]
          if (source._tag !== 'Cron' || state === undefined || !state.enabled) continue
          const { fire: onTime, missed } = decideCron(
            dueBetween(source.cron, Math.max(from, state.since), now, MISSED_KEPT + 1),
            now,
          )
          const latest = missed.at(-1)
          const policy = state.missedRuns ?? trigger.missedRuns
          if (latest !== undefined && policy === 'skip') {
            const sleep = Option.getOrNull(yield* lastSleep)
            const recorded = missed.slice(-MISSED_KEPT)
            for (const at of recorded) {
              yield* addRun(trigger.id, {
                id: randomUUID(),
                at,
                startedAt: null,
                endedAt: null,
                status: 'missed',
                reason: missedReason(at, hostStartedAt, sleep),
                threadId: null,
                runId: null,
              })
            }
            yield* inbox.publish(INBOX_SOURCE, {
              key: triggerKey(trigger.id, 'missed'),
              status: 'missed',
              title: `${trigger.name} skipped at ${clockIn(latest, source.timezone)}`,
              detail: missedReason(latest, hostStartedAt, sleep),
              project: trigger.project,
              threadId: null,
              action: 'run-now',
              at: latest,
            })
          }
          // Run once on wake: the times that went by become one run, unless one is due now anyway.
          const due = onTime ?? (policy === 'wake' ? (latest ?? null) : null)
          if (due !== null)
            yield* fire(trigger, { _tag: 'Cron', scheduledAt: due }, { at: due, cwd: null, manual: false })
        }
        yield* Ref.set(lastTick, now)
        yield* store.update((current) => ({ ...current, aliveAt: now }))
      })

      // Pushes: the remote-tracking refs, read again after anything under `refs` changes. A fetch moves them too; the
      // ref's reflog tells which one moved it, whatever else changed in the same moment.
      const watchGit = Effect.fnUntraced(function* (project: string) {
        const dir = (yield* command(
          'git',
          ['rev-parse', '--path-format=absolute', '--git-common-dir'],
          project,
        )).stdout.trim()
        if (dir === '') return
        const list = command(
          'git',
          ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/remotes'],
          project,
        ).pipe(Effect.map((output) => parseRefs(output.stdout)))
        const pushed = (push: Push) =>
          command('git', ['reflog', 'show', '-n1', '--format=%gs', push.ref, '--'], project).pipe(
            Effect.map((output) => output.stdout.trim() === PUSH_REFLOG),
          )
        const snapshot = yield* Ref.make(yield* list)
        yield* fs.watch(path.join(dir, 'refs'), { recursive: true }).pipe(
          Stream.debounce('500 millis'),
          Stream.runForEach(() =>
            Effect.gen(function* () {
              const after = yield* list
              const pushes = yield* Effect.filter(remoteRefsMoved(yield* Ref.getAndSet(snapshot, after), after), pushed)
              if (pushes.length === 0) return
              const definitions = yield* registry.current
              const data = yield* store.get
              const now = yield* Clock.currentTimeMillis
              const triggers = definitions.triggers.filter(
                (trigger) =>
                  trigger.project === project &&
                  trigger.source._tag === 'Git' &&
                  data.triggers[trigger.id]?.enabled === true,
              )
              for (const push of pushes) {
                for (const trigger of triggers) {
                  yield* fire(
                    trigger,
                    { _tag: 'Git', branch: push.branch, remote: push.remote, sha: push.sha },
                    { at: now, cwd: null, manual: false },
                  )
                }
              }
            }),
          ),
        )
      })

      // File changes: one run per trigger for the changes of a second, from the first file that matches.
      const watchFiles = (project: string) =>
        fs.watch(project, { recursive: true }).pipe(
          Stream.filter((event) => event._tag !== 'Remove'),
          Stream.map((event) => (path.isAbsolute(event.path) ? path.relative(project, event.path) : event.path)),
          Stream.filter((file) => file !== '.git' && !file.startsWith('.git/')),
          Stream.groupedWithin(1000, '1 second'),
          Stream.runForEach((batch) =>
            Effect.gen(function* () {
              const definitions = yield* registry.current
              const data = yield* store.get
              const now = yield* Clock.currentTimeMillis
              const files = [...new Set(batch)]
              for (const trigger of definitions.triggers) {
                const source = trigger.source
                const state = data.triggers[trigger.id]
                if (trigger.project !== project || source._tag !== 'File' || state?.enabled !== true) continue
                const glob = Glob.make(source.glob)
                const guarded = state.loopGuard ?? trigger.loopGuard
                const matched = yield* Effect.filter(files, (file) =>
                  Glob.match(glob, file)
                    ? guarded
                      ? Effect.map(runs.editedByPi(path.join(project, file)), (own) => !own)
                      : Effect.succeed(true)
                    : Effect.succeed(false),
                )
                const changed = matched[0]
                if (changed === undefined) continue
                yield* updateTrigger(trigger.id, (current) => ({ ...current, changed }))
                yield* fire(trigger, { _tag: 'File', path: changed }, { at: now, cwd: null, manual: false })
              }
            }),
          ),
        )

      const watchers = yield* FiberMap.make<string>()
      const watching = yield* Ref.make<ReadonlySet<string>>(new Set())
      const reconcile = Effect.fnUntraced(function* (definitions: Definitions) {
        const wanted = new Set(
          definitions.triggers.flatMap((trigger) =>
            trigger.source._tag === 'Git'
              ? [`git:${trigger.project}`]
              : trigger.source._tag === 'File'
                ? [`file:${trigger.project}`]
                : [],
          ),
        )
        const previous = yield* Ref.getAndSet(watching, wanted)
        for (const key of previous) if (!wanted.has(key)) yield* FiberMap.remove(watchers, key)
        for (const key of wanted) {
          const project = key.slice(key.indexOf(':') + 1)
          const watch = key.startsWith('git:') ? watchGit(project) : watchFiles(project)
          yield* FiberMap.run(
            watchers,
            key,
            watch.pipe(Effect.catchCause((cause) => Effect.logWarning(`Could not watch ${key}`, cause))),
            { onlyIfMissing: true },
          )
        }
      })

      const commandsFile = path.join(home, COMMANDS_FILE)
      const writtenCommands = yield* Ref.make('')
      const writeCommands = Effect.fnUntraced(function* (definitions: Definitions) {
        const list = definitions.triggers.flatMap((trigger) =>
          trigger.source._tag === 'Command'
            ? [{ name: trigger.source.name, description: `${trigger.name}: ${describeAction(trigger.action)}` }]
            : [],
        )
        const text = encodeCommands([...new Map(list.map((entry) => [entry.name, entry])).values()])
        if ((yield* Ref.getAndSet(writtenCommands, text)) === text) return
        yield* fs.makeDirectory(path.dirname(commandsFile), { recursive: true })
        yield* fs.writeFileString(`${commandsFile}.tmp`, text)
        yield* fs.rename(`${commandsFile}.tmp`, commandsFile)
      })

      // Inbox items of a trigger or workflow that is no longer defined could only fail their Retry or Run now.
      const withdrawGone = Effect.fnUntraced(function* (definitions: Definitions) {
        const data = yield* store.get
        const triggers = new Set<string>(definitions.triggers.map((trigger) => trigger.id))
        for (const id of Object.keys(data.triggers).filter((known) => !triggers.has(known))) {
          yield* inbox.withdraw(INBOX_SOURCE, triggerKey(TriggerId.make(id), 'failed'))
          yield* inbox.withdraw(INBOX_SOURCE, triggerKey(TriggerId.make(id), 'missed'))
        }
        const workflows = new Set(data.runs.map((run) => run.workflowId))
        for (const id of [...workflows].filter((known) => !definitions.workflows.has(known))) {
          yield* inbox.withdraw(INBOX_SOURCE, workflowKey(id))
        }
      })

      yield* registry.definitions.pipe(
        Stream.runForEach((definitions) =>
          Effect.gen(function* () {
            const now = yield* Clock.currentTimeMillis
            yield* store.update((data) => {
              const missing = definitions.triggers.filter((trigger) => data.triggers[trigger.id] === undefined)
              if (missing.length === 0) return data
              const added = Object.fromEntries(missing.map((trigger) => [trigger.id, newState(now)]))
              return { ...data, triggers: { ...data.triggers, ...added } }
            })
            yield* reconcile(definitions)
            yield* withdrawGone(definitions)
            yield* writeCommands(definitions).pipe(
              Effect.catchCause((cause) => Effect.logWarning(`Could not write ${commandsFile}`, cause)),
            )
          }),
        ),
        Effect.forkScoped,
      )

      yield* Stream.tick(TICK).pipe(
        Stream.runForEach(() => tick.pipe(Effect.catchCause((cause) => Effect.logWarning('Cron tick failed', cause)))),
        Effect.forkScoped,
      )

      // Settled threads: a run that ended, seen as a summary that went from working to done or failed.
      const statuses = yield* Ref.make<ReadonlyMap<ThreadId, ThreadStatus> | null>(null)
      yield* threads.live.pipe(
        Stream.runForEach((live) =>
          Effect.gen(function* () {
            const before = yield* Ref.getAndSet(
              statuses,
              new Map([...live].map(([id, summary]) => [id, summary.status])),
            )
            if (before === null) return
            const settled = [...live].filter(([id, summary]) => {
              const was = before.get(id)
              return (
                (was === 'working' || was === 'needs-you') && (summary.status === 'done' || summary.status === 'failed')
              )
            })
            if (settled.length === 0) return
            const definitions = yield* registry.current
            const data = yield* store.get
            const own = yield* runs.own
            const now = yield* Clock.currentTimeMillis
            for (const [threadId, summary] of settled) {
              for (const trigger of definitions.triggers) {
                const state = data.triggers[trigger.id]
                if (trigger.source._tag !== 'Settled' || state?.enabled !== true) continue
                if (!within(trigger.project, summary.cwd)) continue
                if (state.runs.some((past) => past.threadId === threadId)) continue
                if ((state.loopGuard ?? trigger.loopGuard) && own.has(threadId)) continue
                yield* fire(
                  trigger,
                  {
                    _tag: 'Settled',
                    threadId,
                    title: summary.title,
                    status: summary.status === 'failed' ? 'failed' : 'done',
                  },
                  { at: now, cwd: null, manual: false },
                )
              }
            }
          }),
        ),
        Effect.forkScoped,
      )

      const webhook = Effect.fn('Triggers.webhook')(function* (
        secret: string,
        name: string,
        body: Uint8Array,
        headers: Readonly<Record<string, string | undefined>>,
      ) {
        const definitions = yield* registry.current
        const data = yield* store.get
        const trigger = definitions.triggers.find(
          (candidate) =>
            candidate.source._tag === 'Webhook' &&
            candidate.source.name === name &&
            data.triggers[candidate.id]?.secret === secret,
        )
        const state = trigger === undefined ? undefined : data.triggers[trigger.id]
        if (trigger === undefined || state === undefined) return 404
        if (!state.enabled) return 409
        const signed = signatureValid(secret, body, headers['x-hub-signature-256'])
        if (signed === false) return 401
        yield* updateTrigger(trigger.id, (current) => ({ ...current, signed: signed === true }))
        const text = new TextDecoder().decode(body)
        const payload = Option.getOrElse(decodeJson(text), (): unknown => text)
        const now = yield* Clock.currentTimeMillis
        yield* fire(
          trigger,
          { _tag: 'Webhook', name, body: payload, headers: forwardedHeaders(headers) },
          { at: now, cwd: null, manual: false },
        )
        return 202
      })

      const onCommand = Effect.fn('Triggers.command')(function* (
        name: string,
        args: string,
        cwd: string,
        threadId: ThreadId | null,
      ) {
        const definitions = yield* registry.current
        const matching = definitions.triggers.filter(
          (trigger) => trigger.source._tag === 'Command' && trigger.source.name === name,
        )
        const trigger = matching.find((candidate) => within(candidate.project, cwd)) ?? matching[0]
        if (trigger === undefined) return 'unknown'
        if ((yield* store.get).triggers[trigger.id]?.enabled !== true) return 'paused'
        const now = yield* Clock.currentTimeMillis
        yield* fire(trigger, { _tag: 'Command', name, args, threadId }, { at: now, cwd, manual: false })
        return 'started'
      })

      yield* inbox.handle(INBOX_SOURCE, (key) => {
        const workflow = key.startsWith('workflow:') ? key.slice('workflow:'.length) : null
        const trigger = /^trigger:(.+):(failed|missed)$/.exec(key)?.[1]
        const effect =
          workflow !== null
            ? Effect.asVoid(runWorkflow(WorkflowId.make(workflow)))
            : trigger !== undefined
              ? run(TriggerId.make(trigger))
              : Effect.fail(new WorkflowError({ message: 'This item has nothing to run.' }))
        return effect.pipe(
          Effect.andThen(inbox.withdraw(INBOX_SOURCE, key)),
          Effect.mapError((error) => new InboxError({ message: error.message })),
        )
      })

      return Triggers.of({
        run,
        runWorkflow,
        setEnabled: (id, enabled) =>
          setting((state, now) =>
            // A trigger that resumes starts afresh: the times it was paused are not missed.
            enabled ? { ...state, enabled, since: state.enabled ? state.since : now } : { ...state, enabled },
          )(id),
        setMissedRuns: (id, policy) => setting((state) => ({ ...state, missedRuns: policy }))(id),
        setLoopGuard: (id, enabled) => setting((state) => ({ ...state, loopGuard: enabled }))(id),
        webhook,
        command: onCommand,
      })
    }),
  )
}

/** The Inbox key of a trigger's latest failed or missed run. */
export function triggerKey(id: TriggerId, kind: 'failed' | 'missed'): string {
  return `trigger:${id}:${kind}`
}

/** The project a folder belongs to, else the folder itself. */
export function workspaceOf(definitions: Definitions, cwd: string): Workspace {
  const project = [...definitions.workspaces.values()]
    .filter((workspace) => within(workspace.path, cwd))
    .sort((a, b) => b.path.length - a.path.length)[0]
  return project ?? { path: cwd, name: nameOf(cwd), color: colorOf([], cwd) }
}

function busy(state: TriggerState): boolean {
  const latest = state.runs.find((run) => run.status !== 'missed' && run.status !== 'skipped')
  return latest !== undefined && (latest.status === 'running' || latest.status === 'needs-you')
}

function newState(now: number): TriggerState {
  return {
    enabled: true,
    missedRuns: null,
    loopGuard: null,
    secret: randomBytes(16).toString('hex'),
    since: now,
    runs: [],
    signed: null,
    changed: null,
  }
}

function describeAction(action: Action): string {
  return action._tag === 'Prompt' ? 'runs a prompt' : `runs the workflow ${action.name}`
}

function clockIn(at: number, timeZone: string): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }).format(at)
}

function mapValues<A, B>(record: Readonly<Record<string, A>>, f: (value: A) => B): Record<string, B> {
  return Object.fromEntries(Object.entries(record).map(([key, value]) => [key, f(value)]))
}

const decodeJson = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Unknown))
const encodeCommands = Schema.encodeSync(Schema.fromJsonString(CommandList))
