import { SettingsError } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Schema, type Stream, SubscriptionRef } from 'effect'
import { HostPaths } from './HostPaths.ts'

/** pier's own state in `state.json`: the projects in the order they were added, and what the user did to threads. */
export const StateData = Schema.Struct({
  projects: Schema.Array(Schema.String),
  pinned: Schema.Array(Schema.String),
  /** Unix milliseconds each snoozed thread comes back at. */
  snoozed: Schema.Record(Schema.String, Schema.Number),
  /** Unix milliseconds each settled thread was settled at. */
  settled: Schema.Record(Schema.String, Schema.Number),
})
export type StateData = typeof StateData.Type

export const EMPTY_STATE: StateData = { projects: [], pinned: [], snoozed: {}, settled: {} }

export class PierState extends Context.Service<
  PierState,
  {
    /** The current state, then every change to it. */
    readonly changes: Stream.Stream<StateData>
    readonly get: Effect.Effect<StateData>
    /** Adds the folders that are not projects yet, in order. */
    addProjects(paths: readonly string[]): Effect.Effect<void, SettingsError>
    setPinned(id: string, pinned: boolean): Effect.Effect<void, SettingsError>
    snooze(id: string, until: number | null): Effect.Effect<void, SettingsError>
    settle(id: string, at: number | null): Effect.Effect<void, SettingsError>
  }
>()('pier/State') {
  static readonly layer = Layer.effect(
    PierState,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const { home } = yield* HostPaths
      const file = path.join(home, 'state.json')

      const text = yield* fs.readFileString(file).pipe(Effect.option)
      const loaded = Option.flatMap(text, decodeState)
      if (Option.isSome(text) && Option.isNone(loaded)) {
        yield* Effect.logWarning(`${file} is not valid pier state; starting from an empty one`)
      }
      const state = yield* SubscriptionRef.make(Option.getOrElse(loaded, () => EMPTY_STATE))

      const update = (f: (state: StateData) => StateData) =>
        SubscriptionRef.modifyEffect(state, (current) => {
          const next = f(current)
          if (next === current) return Effect.succeed([undefined, current] as const)
          return fs.makeDirectory(home, { recursive: true }).pipe(
            Effect.andThen(fs.writeFileString(`${file}.tmp`, `${JSON.stringify(next, null, 2)}\n`)),
            Effect.andThen(fs.rename(`${file}.tmp`, file)),
            Effect.mapError((cause) => new SettingsError({ message: `Could not write ${file}: ${cause.message}` })),
            Effect.as([undefined, next] as const),
          )
        })

      return PierState.of({
        changes: SubscriptionRef.changes(state),
        get: SubscriptionRef.get(state),
        addProjects: (paths) =>
          update((current) => {
            const added = [...new Set(paths)].filter((candidate) => !current.projects.includes(candidate))
            return added.length === 0 ? current : { ...current, projects: [...current.projects, ...added] }
          }),
        setPinned: (id, pinned) =>
          update((current) =>
            current.pinned.includes(id) === pinned
              ? current
              : {
                  ...current,
                  pinned: pinned ? [...current.pinned, id] : current.pinned.filter((other) => other !== id),
                },
          ),
        snooze: (id, until) => update((current) => ({ ...current, snoozed: withKey(current.snoozed, id, until) })),
        settle: (id, at) => update((current) => ({ ...current, settled: withKey(current.settled, id, at) })),
      })
    }),
  )
}

const decodeState = Schema.decodeUnknownOption(Schema.fromJsonString(StateData))

function withKey(
  record: Readonly<Record<string, number>>,
  key: string,
  value: number | null,
): Readonly<Record<string, number>> {
  const rest = Object.fromEntries(Object.entries(record).filter(([other]) => other !== key))
  return value === null ? rest : { ...rest, [key]: value }
}
