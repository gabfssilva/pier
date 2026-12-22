import { randomUUID } from 'node:crypto'
import type { NewThread, RunOrigin, ThreadId, WorkflowRun, Workspace } from '@pier/protocol'
import { WorkflowError, WorkflowRunId } from '@pier/protocol'
import { Clock, Context, Deferred, Effect, Layer, Option, Ref, Semaphore, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { lookup } from '../catalog.ts'
import { Inbox } from '../inbox/Inbox.ts'
import { Models } from '../Models.ts'
import type { UsageTotals } from '../pi/session.ts'
import { Threads } from '../Threads.ts'
import type { LiveThread } from '../thread/live.ts'
import type { WorkflowDefinition } from './definitions.ts'
import { parseModel, workflowBudget } from './definitions.ts'
import { spawnRunner } from './process.ts'
import type { Outcome } from './run.ts'
import {
  askAnswered,
  askOpened,
  finished,
  HOST_STOPPED,
  interrupted,
  keepRuns,
  newRun,
  overBudget,
  rowAdded,
  rowChanged,
  rowMarked,
  statusOf,
  stepEnded,
  stepNoted,
  stepStarted,
  withOutline,
} from './run.ts'
import { HISTORY_KEPT, WorkflowStore } from './Store.ts'
import type { RunnerMessage, WorkflowEvent } from './wire.ts'

/** How a thread pier started ended. */
export type ThreadEnd = {
  readonly thread: LiveThread
  /** The last answer. */
  readonly text: string
  /** Why the run did not finish; null when it did. */
  readonly error: string | null
}

/** Items of this source are a workflow run or a trigger run that failed or was missed. */
export const INBOX_SOURCE = 'workflows'

const DEFAULT_CONCURRENCY = 2
/** How long after its thread ends an edit still counts as pi's own, for a file change that arrives late. */
const EDIT_WINDOW_MS = 10_000

/** Workflow runs, and the threads triggers and workflows start. */
export class Runs extends Context.Service<
  Runs,
  {
    /** Starts a run of the workflow, which goes on in the background; `ended` waits for its end. */
    start(
      workflow: WorkflowDefinition,
      run: {
        readonly workspace: Workspace
        readonly cwd: string
        readonly origin: RunOrigin
        readonly event: WorkflowEvent
      },
    ): Effect.Effect<{ readonly id: WorkflowRunId; readonly ended: Effect.Effect<WorkflowRun> }, WorkflowError>
    answer(runId: WorkflowRunId, step: number, approved: boolean): Effect.Effect<void, WorkflowError>
    /** The run, then every change to it. */
    watch(runId: WorkflowRunId): Stream.Stream<WorkflowRun, WorkflowError>
    /** Starts a thread for a trigger or a workflow, titled `title`. */
    startThread(request: NewThread, title: string): Effect.Effect<ThreadId, WorkflowError>
    /** Follows a thread pier started until its run ends; `onChange` sees every state until then. */
    follow(id: ThreadId, onChange: (thread: LiveThread) => Effect.Effect<void>): Effect.Effect<ThreadEnd, WorkflowError>
    /** Threads triggers and workflows started since the host started. */
    readonly own: Effect.Effect<ReadonlySet<ThreadId>>
    /** Whether a thread pier started edited `file` while it works or shortly before it ended. */
    editedByPi(file: string): Effect.Effect<boolean>
  }
>()('pier/workflows/Runs') {
  static readonly layer = Layer.effect(
    Runs,
    Effect.gen(function* () {
      const store = yield* WorkflowStore
      const threads = yield* Threads
      const models = yield* Models
      const inbox = yield* Inbox
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const scope = yield* Effect.scope
      const asks = yield* Ref.make<ReadonlyMap<string, Deferred.Deferred<boolean>>>(new Map())
      const own = yield* Ref.make<ReadonlySet<ThreadId>>(new Set())
      const edits = yield* Ref.make<
        ReadonlyMap<ThreadId, { readonly touched: ReadonlySet<string>; readonly endedAt: number | null }>
      >(new Map())

      // Runs the host was running when it stopped end here, since nothing else will end them.
      const startedAt = yield* Clock.currentTimeMillis
      const live = (yield* store.get).runs.filter((run) => run.status === 'running' || run.status === 'needs-you')
      yield* store.update((data) => ({ ...data, runs: data.runs.map((run) => interrupted(run, startedAt)) }))
      for (const run of live) {
        yield* inbox.publish(INBOX_SOURCE, {
          key: workflowKey(run.workflowId),
          status: 'failed',
          title: `${run.workflow} #${run.number} failed`,
          detail: HOST_STOPPED,
          project: run.workspace.path,
          threadId: null,
          action: 'retry',
          at: startedAt,
        })
      }

      const modifyRun = <A>(id: WorkflowRunId, f: (run: WorkflowRun) => readonly [A, WorkflowRun]) =>
        store.modify((data) => {
          const index = data.runs.findIndex((run) => run.id === id)
          const run = data.runs[index]
          if (run === undefined) return [Option.none<A>(), data] as const
          const [result, changed] = f(run)
          const next = { ...changed, status: statusOf(changed) }
          return [Option.some(result), { ...data, runs: data.runs.toSpliced(index, 1, next) }] as const
        })
      const updateRun = (id: WorkflowRunId, f: (run: WorkflowRun) => WorkflowRun) =>
        modifyRun(id, (run) => [undefined, f(run)] as const).pipe(Effect.asVoid)
      const getRun = (id: WorkflowRunId) =>
        Effect.map(store.get, (data) => Option.fromNullishOr(data.runs.find((run) => run.id === id)))

      const startThread = Effect.fn('Runs.startThread')(function* (request: NewThread, title: string) {
        const id = yield* threads
          .start(request, 'trigger')
          .pipe(Effect.mapError((error) => new WorkflowError({ message: error.message })))
        yield* Ref.update(own, (set) => new Set([...set, id]))
        yield* threads.rename(id, title).pipe(Effect.ignore)
        return id
      })

      const follow = (id: ThreadId, onChange: (thread: LiveThread) => Effect.Effect<void>) =>
        threads.thread(id).pipe(
          // A streaming answer changes the thread on every token; what a run shows changes far less often.
          Stream.changesWith(
            (a, b) =>
              a.asks === b.asks &&
              a.usage === b.usage &&
              a.touched === b.touched &&
              a.running === b.running &&
              a.current?.parts === b.current?.parts &&
              a.current?.endedAt === b.current?.endedAt,
          ),
          Stream.tap((thread) =>
            Effect.gen(function* () {
              const now = yield* Clock.currentTimeMillis
              const done = runEnded(thread)
              yield* Ref.update(edits, (map) => {
                const kept = [...map].filter(([, edit]) => edit.endedAt === null || now - edit.endedAt < EDIT_WINDOW_MS)
                return new Map([...kept, [id, { touched: thread.touched, endedAt: done ? now : null }]])
              })
              yield* onChange(thread)
            }),
          ),
          Stream.takeUntil(runEnded),
          Stream.runLast,
          Effect.mapError(() => new WorkflowError({ message: 'The thread is no longer there.' })),
          Effect.flatMap(
            Option.match({
              onNone: () => Effect.fail(new WorkflowError({ message: 'The thread is no longer there.' })),
              onSome: (thread) => Effect.succeed(endOf(thread)),
            }),
          ),
        )

      const editedByPi = (file: string) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          return [...(yield* Ref.get(edits)).values()].some(
            (edit) => edit.touched.has(file) && (edit.endedAt === null || now - edit.endedAt < EDIT_WINDOW_MS),
          )
        })

      /** Runs the workflow's file until it returns, throws, exits or goes past its budget. */
      const execute = Effect.fnUntraced(function* (
        initial: WorkflowRun,
        workflow: WorkflowDefinition,
        event: WorkflowEvent,
      ) {
        const id = initial.id
        const runner = yield* spawnRunner('run', workflow.id, initial.cwd).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
        )
        const outcome = yield* Ref.make<Outcome | null>(null)
        const usage = yield* Ref.make<ReadonlyMap<ThreadId, UsageTotals>>(new Map())
        const slots = yield* Semaphore.make(workflow.exports.concurrency ?? DEFAULT_CONCURRENCY)
        const title = `${initial.workflow} #${initial.number}`
        yield* runner.send({ _tag: 'Start', event, cwd: initial.cwd, project: workflow.project })

        const countUsage = (threadId: ThreadId, totals: UsageTotals) =>
          Effect.gen(function* () {
            const all = yield* Ref.updateAndGet(usage, (map) => new Map([...map, [threadId, totals]]))
            const sum = [...all.values()].reduce(
              (total, each) => ({ tokens: total.tokens + each.input + each.output, cost: total.cost + each.cost }),
              { tokens: 0, cost: 0 },
            )
            yield* updateRun(id, (run) => ({ ...run, usage: sum }))
          })

        const child = Effect.fnUntraced(function* (message: Extract<RunnerMessage, { readonly _tag: 'Thread' }>) {
          const model = message.model === null ? null : parseModel(message.model)
          const catalog = Option.getOrElse(yield* Stream.runHead(models.catalog), () => new Map())
          const name = model === null ? null : (lookup(catalog, model)?.info.name ?? model.id)
          yield* updateRun(id, (run) =>
            rowAdded(run, message.step, { id: message.id, label: message.label, model: name }),
          )
          const ended = yield* Effect.gen(function* () {
            if (message.model !== null && model === null) {
              return yield* new WorkflowError({ message: `${message.model} is not a model: use provider/id` })
            }
            const threadId = yield* startThread(
              {
                cwd: message.cwd ?? initial.cwd,
                text: message.prompt,
                attachments: [],
                placement: { _tag: 'Local', branch: null },
                model,
                level: message.level,
                permission: message.permission ?? 'ask',
                codemode: 'default',
              },
              `${title} · ${message.label}`,
            )
            yield* updateRun(id, (run) =>
              rowChanged(run, message.id, (row) => ({ ...row, status: 'running', note: message.working, threadId })),
            )
            yield* runner.send({ _tag: 'ThreadStarted', id: message.id, threadId })
            return yield* follow(threadId, (thread) =>
              Effect.andThen(
                countUsage(threadId, thread.usage),
                updateRun(id, (run) =>
                  rowChanged(run, message.id, (row) => ({
                    ...row,
                    status: thread.asks.length > 0 ? 'needs-you' : 'running',
                  })),
                ),
              ),
            )
          }).pipe(slots.withPermits(1), Effect.result)
          const error = ended._tag === 'Failure' ? ended.failure.message : ended.success.error
          yield* updateRun(id, (run) =>
            rowChanged(run, message.id, (row) =>
              error === null ? { ...row, status: 'done', note: null } : { ...row, status: 'failed', note: error },
            ),
          )
          yield* runner.send({
            _tag: 'ThreadEnded',
            id: message.id,
            text: ended._tag === 'Success' ? ended.success.text : '',
            error,
          })
        })

        const ask = Effect.fnUntraced(function* (message: Extract<RunnerMessage, { readonly _tag: 'Ask' }>) {
          const answered = yield* Deferred.make<boolean>()
          const now = yield* Clock.currentTimeMillis
          const index = yield* modifyRun(id, (run) => {
            const opened = askOpened(run, message, now)
            return [opened.index, opened.run] as const
          })
          if (Option.isNone(index)) return
          const key = askKey(id, index.value)
          yield* Ref.update(asks, (map) => new Map([...map, [key, answered]]))
          const approved = yield* Deferred.await(answered)
          yield* Ref.update(asks, (map) => new Map([...map].filter(([other]) => other !== key)))
          const at = yield* Clock.currentTimeMillis
          yield* updateRun(id, (run) => askAnswered(run, index.value, approved, at))
          yield* runner.send({ _tag: 'Answer', id: message.id, approved })
        })

        const handle = Effect.fnUntraced(function* (message: RunnerMessage) {
          const now = yield* Clock.currentTimeMillis
          switch (message._tag) {
            case 'Describe':
              return yield* updateRun(id, (run) =>
                withOutline(run, message.exports.steps ?? [], workflowBudget(message.exports)),
              )
            case 'StepStart':
              return yield* updateRun(id, (run) => stepStarted(run, message.title, now))
            case 'StepNote':
              return yield* updateRun(id, (run) => stepNoted(run, message.title, message.text))
            case 'StepEnd':
              return yield* updateRun(id, (run) => stepEnded(run, message.title, message.error, now))
            case 'Thread':
              return yield* Effect.forkScoped(child(message))
            case 'Mark':
              return yield* updateRun(id, (run) => rowMarked(run, message.id, message.text, message.tone))
            case 'Ask':
              return yield* Effect.forkScoped(ask(message))
            case 'Done':
              return yield* Ref.set(outcome, { _tag: 'Done', summary: message.summary })
            case 'Failed':
              return yield* Ref.set(outcome, { _tag: 'Failed', error: message.error, step: message.step })
          }
        })

        const consume = runner.messages.pipe(
          Stream.takeUntil((message) => message._tag === 'Done' || message._tag === 'Failed'),
          Stream.runForEach(handle),
          Effect.catchCause((cause) => Effect.logWarning(`The runner of ${title} failed`, cause)),
          Effect.andThen(Ref.get(outcome)),
          Effect.flatMap((ended) =>
            ended !== null
              ? Effect.succeed(ended)
              : Effect.map(
                  runner.stderr,
                  (stderr): Outcome => ({
                    _tag: 'Failed',
                    error: stderr === '' ? 'The workflow exited before it finished.' : stderr,
                    step: null,
                  }),
                ),
          ),
        )

        const watchdog = Effect.gen(function* () {
          while (true) {
            yield* Effect.sleep('1 second')
            const now = yield* Clock.currentTimeMillis
            const run = yield* getRun(id)
            const over = Option.isSome(run) ? overBudget(run.value, now) : null
            if (Option.isSome(run) && over !== null) {
              const working = run.value.steps.find((step) => step.status === 'running' || step.status === 'needs-you')
              return { _tag: 'Failed', error: `Stopped at its budget: ${over}`, step: working?.title ?? null } as const
            }
          }
        })

        const result = yield* Effect.raceFirst(consume, watchdog)
        if (result._tag === 'Failed') {
          const working = [...(yield* Ref.get(usage)).keys()]
          yield* Effect.forEach(working, (threadId) => threads.stop(threadId).pipe(Effect.ignore), { discard: true })
        }
        const now = yield* Clock.currentTimeMillis
        yield* updateRun(id, (run) => finished(run, result, now))
        if (result._tag === 'Failed') {
          yield* inbox.publish(INBOX_SOURCE, {
            key: workflowKey(workflow.id),
            status: 'failed',
            title: `${title} failed`,
            detail: result.error,
            project: workflow.project,
            threadId: null,
            action: 'retry',
            at: now,
          })
        }
        return Option.getOrElse(yield* getRun(id), () => finished(initial, result, now))
      })

      const start = Effect.fn('Runs.start')(function* (
        workflow: WorkflowDefinition,
        request: {
          readonly workspace: Workspace
          readonly cwd: string
          readonly origin: RunOrigin
          readonly event: WorkflowEvent
        },
      ) {
        if (workflow.error !== null) return yield* new WorkflowError({ message: workflow.error })
        const now = yield* Clock.currentTimeMillis
        const id = WorkflowRunId.make(randomUUID())
        const run = yield* store.modify((data) => {
          const previous = data.runs.filter((run) => run.workflowId === workflow.id).map((run) => run.number)
          const run = newRun({
            id,
            workflowId: workflow.id,
            workflow: workflow.name,
            number: Math.max(0, ...previous) + 1,
            workspace: request.workspace,
            cwd: request.cwd,
            origin: request.origin,
            startedAt: now,
            budget: workflowBudget(workflow.exports),
            steps: workflow.exports.steps ?? [],
          })
          return [run, { ...data, runs: keepRuns([run, ...data.runs], HISTORY_KEPT) }] as const
        })
        const ended = yield* Deferred.make<WorkflowRun>()
        yield* execute(run, workflow, request.event).pipe(
          Effect.scoped,
          Effect.flatMap((last) => Deferred.succeed(ended, last)),
          Effect.forkIn(scope),
        )
        return { id, ended: Deferred.await(ended) }
      })

      const answer = Effect.fn('Runs.answer')(function* (runId: WorkflowRunId, step: number, approved: boolean) {
        const waiting = (yield* Ref.get(asks)).get(askKey(runId, step))
        if (waiting === undefined) return yield* new WorkflowError({ message: 'This ask is no longer waiting.' })
        yield* Deferred.succeed(waiting, approved)
      })

      const watch = (runId: WorkflowRunId) =>
        store.changes.pipe(
          Stream.map((data) => data.runs.find((run) => run.id === runId)),
          Stream.mapEffect((run) =>
            run === undefined
              ? Effect.fail(new WorkflowError({ message: 'pier no longer keeps this run.' }))
              : Effect.succeed(run),
          ),
          Stream.changes,
        )

      return Runs.of({
        start,
        answer,
        watch,
        startThread,
        follow,
        own: Ref.get(own),
        editedByPi,
      })
    }),
  )
}

/** The Inbox key of a workflow's latest failed run. */
export function workflowKey(id: string): string {
  return `workflow:${id}`
}

function askKey(runId: WorkflowRunId, step: number): string {
  return `${runId}/${step}`
}

/** The prompt pier sent has had its run: the turn that carries it ended and pi is idle. */
function runEnded(thread: LiveThread): boolean {
  const current = thread.current
  return current !== null && current.prompt !== null && current.endedAt !== null && !thread.running
}

function endOf(thread: LiveThread): ThreadEnd {
  const last = thread.turns.at(-1)
  if (last === undefined) return { thread, text: '', error: 'The thread ended without an answer.' }
  switch (last.status) {
    case 'done':
      return { thread, text: last.answer, error: null }
    case 'aborted':
      return { thread, text: last.answer, error: last.error ?? 'Stopped' }
    case 'exited':
      return { thread, text: last.answer, error: last.error ?? 'pi exited during the run' }
    case 'failed':
    case 'working':
      return { thread, text: last.answer, error: last.error ?? 'The run failed' }
  }
}
