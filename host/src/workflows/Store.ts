import { MissedRuns, TriggerRun, WorkflowRun } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Schema, Stream, SubscriptionRef } from 'effect'
import { HostPaths } from '../HostPaths.ts'

/** What the Triggers tab set for a trigger, and what happened to it; created the first time pier sees the trigger. */
export const TriggerState = Schema.Struct({
  enabled: Schema.Boolean,
  /** Set once the user picks; the definition's default applies until then. */
  missedRuns: Schema.NullOr(MissedRuns),
  loopGuard: Schema.NullOr(Schema.Boolean),
  /** The webhook path's secret, which never goes in the project's files. */
  secret: Schema.String,
  /** Unix milliseconds: cron times before this are not the trigger's, since it did not exist or was paused. */
  since: Schema.Number,
  /** Newest first. */
  runs: Schema.Array(TriggerRun),
  /** Whether the latest webhook delivery carried a valid signature. */
  signed: Schema.NullOr(Schema.Boolean),
  /** The file whose change fired the latest run. */
  changed: Schema.NullOr(Schema.String),
})
export type TriggerState = typeof TriggerState.Type

/** `workflows.json` in pier's folder. */
export const StoreData = Schema.Struct({
  /** Unix milliseconds the host was last known to be running, for cron times missed while it was not. */
  aliveAt: Schema.NullOr(Schema.Number),
  triggers: Schema.Record(Schema.String, TriggerState),
  /** Workflow runs, newest first. */
  runs: Schema.Array(WorkflowRun),
})
export type StoreData = typeof StoreData.Type

export const EMPTY_STORE: StoreData = { aliveAt: null, triggers: {}, runs: [] }

/** Runs kept per workflow and per trigger. */
export const HISTORY_KEPT = 30

/** Trigger settings and run history, kept in memory and written to `workflows.json` shortly after each change. */
export class WorkflowStore extends Context.Service<
  WorkflowStore,
  {
    /** The data as it was when the host started. */
    readonly loaded: StoreData
    readonly get: Effect.Effect<StoreData>
    readonly changes: Stream.Stream<StoreData>
    update(f: (data: StoreData) => StoreData): Effect.Effect<void>
    modify<A>(f: (data: StoreData) => readonly [A, StoreData]): Effect.Effect<A>
  }
>()('pier/workflows/WorkflowStore') {
  static readonly layer = Layer.effect(
    WorkflowStore,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { home } = yield* HostPaths
      const file = path.join(home, 'workflows.json')

      const text = yield* fs.readFileString(file).pipe(Effect.option)
      const decoded = Option.flatMap(text, decodeStore)
      if (Option.isSome(text) && Option.isNone(decoded)) {
        yield* Effect.logWarning(`${file} is not valid workflow state; starting from an empty one`)
      }
      const loaded = Option.getOrElse(decoded, () => EMPTY_STORE)
      const data = yield* SubscriptionRef.make(loaded)

      const write = (value: StoreData) =>
        fs.makeDirectory(home, { recursive: true }).pipe(
          Effect.andThen(fs.writeFileString(`${file}.tmp`, encodeStore(value))),
          Effect.andThen(fs.rename(`${file}.tmp`, file)),
          Effect.catchCause((cause) => Effect.logWarning(`Could not write ${file}`, cause)),
        )

      yield* SubscriptionRef.changes(data).pipe(
        Stream.drop(1),
        Stream.debounce('300 millis'),
        Stream.runForEach(write),
        Effect.forkScoped,
      )
      yield* Effect.addFinalizer(() => SubscriptionRef.get(data).pipe(Effect.flatMap(write)))

      return WorkflowStore.of({
        loaded,
        get: SubscriptionRef.get(data),
        changes: SubscriptionRef.changes(data),
        update: (f) => SubscriptionRef.update(data, f),
        modify: (f) => SubscriptionRef.modify(data, f),
      })
    }),
  )
}

const decodeStore = Schema.decodeUnknownOption(Schema.fromJsonString(StoreData))
const encodeStore = Schema.encodeSync(Schema.fromJsonString(StoreData))
