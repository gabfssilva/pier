import { WorkflowError, WorkflowsRpcs } from '@pier/protocol'
import { Clock, Effect, Layer, Stream } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { Inbox } from '../inbox/Inbox.ts'
import { buildBoard } from './board.ts'
import { Registry } from './Registry.ts'
import { Runs } from './Runs.ts'
import { WorkflowStore } from './Store.ts'
import { Triggers } from './Triggers.ts'

/** The workflow services; the RPC handlers and the HTTP routes share one instance of each. */
export const WorkflowServices = Triggers.layer.pipe(
  Layer.provideMerge(Runs.layer),
  Layer.provideMerge(Layer.mergeAll(Registry.layer, WorkflowStore.layer, Inbox.layer)),
)

/** Every RPC of `WorkflowsRpcs`. */
export const WorkflowsHandlers = WorkflowsRpcs.toLayer(
  Effect.gen(function* () {
    const registry = yield* Registry
    const store = yield* WorkflowStore
    const runs = yield* Runs
    const triggers = yield* Triggers
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner

    // Next runs move on with the clock, so the board is built again every half minute as well.
    const board = Stream.zipLatestAll(registry.definitions, store.changes, Stream.tick('30 seconds')).pipe(
      Stream.mapEffect(([definitions, data]) =>
        Effect.map(Clock.currentTimeMillis, (now) => buildBoard(definitions, data, registry.timezone, now)),
      ),
    )

    return WorkflowsRpcs.of({
      WatchWorkflows: () => board,
      WatchWorkflowRun: ({ runId }) => runs.watch(runId),
      RunWorkflow: ({ workflowId }) => triggers.runWorkflow(workflowId),
      RunTrigger: ({ triggerId }) => triggers.run(triggerId),
      SetTriggerEnabled: ({ triggerId, enabled }) => triggers.setEnabled(triggerId, enabled),
      SetMissedRuns: ({ triggerId, policy }) => triggers.setMissedRuns(triggerId, policy),
      SetLoopGuard: ({ triggerId, enabled }) => triggers.setLoopGuard(triggerId, enabled),
      AnswerWorkflowAsk: ({ runId, step, approved }) => runs.answer(runId, step, approved),
      OpenWorkflowSource: ({ workflowId }) =>
        Effect.gen(function* () {
          const definitions = yield* registry.current
          if (!definitions.workflows.has(workflowId)) {
            return yield* new WorkflowError({ message: 'This workflow is no longer in .pi/workflows.' })
          }
          // `.ts` is a video type to Launch Services, so the file opens in the default text editor instead.
          const output = yield* run('open', ['-t', workflowId]).pipe(
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
            Effect.mapError((error) => new WorkflowError({ message: error.message })),
          )
          if (output.code !== 0) return yield* new WorkflowError({ message: output.stderr.trim() })
        }),
    })
  }),
).pipe(Layer.provide(WorkflowServices))
