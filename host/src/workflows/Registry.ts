import type { DefinitionProblem, WorkflowId, Workspace } from '@pier/protocol'
import { Context, Effect, FileSystem, Layer, Option, Path, Ref, Result, Stream, SubscriptionRef } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { Projects } from '../Projects.ts'
import { PierState } from '../State.ts'
import { colorOf, nameOf } from '../sidebar.ts'
import type { TriggerDefinition, WorkflowDefinition } from './definitions.ts'
import { decodeTriggersFile, TRIGGERS_FILE, triggersOf, WORKFLOWS_DIR, workflowIdOf } from './definitions.ts'
import { describeWorkflow } from './process.ts'

/** Every trusted project's workflows and triggers. */
export type Definitions = {
  readonly workflows: ReadonlyMap<WorkflowId, WorkflowDefinition>
  readonly triggers: readonly TriggerDefinition[]
  readonly problems: readonly DefinitionProblem[]
  /** Each project's name and colour, by its folder. */
  readonly workspaces: ReadonlyMap<string, Workspace>
}

/** The definitions in the projects' `.pi` folders, read again every few seconds and whenever the projects change. */
export class Registry extends Context.Service<
  Registry,
  {
    /** The definitions once the first scan ends, then every change to them. */
    readonly definitions: Stream.Stream<Definitions>
    readonly current: Effect.Effect<Definitions>
    /** The IANA zone the host's clock is in, which cron times use unless a trigger sets its own. */
    readonly timezone: string
  }
>()('pier/workflows/Registry') {
  static readonly layer = Layer.effect(
    Registry,
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const state = yield* PierState
      const projects = yield* Projects
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone
      const ref = yield* SubscriptionRef.make<Definitions | null>(null)
      /** Described workflow files by path, with the modification time they were described at. */
      const described = yield* Ref.make<
        ReadonlyMap<string, { readonly mtime: number; readonly def: WorkflowDefinition }>
      >(new Map())

      const mtimeOf = (file: string) =>
        fs.stat(file).pipe(
          Effect.map((info) =>
            Option.getOrElse(
              Option.map(info.mtime, (date) => date.getTime()),
              () => 0,
            ),
          ),
          Effect.option,
        )

      const workflowOf = Effect.fnUntraced(function* (project: string, file: string, mtime: number) {
        const cached = (yield* Ref.get(described)).get(file)
        if (cached !== undefined && cached.mtime === mtime) return cached.def
        const { exports, error } = yield* describeWorkflow(file, project).pipe(
          Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          Effect.catchCause((cause) => Effect.succeed({ exports: {}, error: `Could not load it: ${cause}` })),
        )
        const name = path.basename(file, '.ts')
        const def: WorkflowDefinition = { id: workflowIdOf(project, name), name, project, exports, error }
        yield* Ref.update(described, (map) => new Map([...map, [file, { mtime, def }]]))
        return def
      })

      const scanProject = Effect.fnUntraced(function* (project: string) {
        const trust = yield* projects.trustOf(project)
        // pi loads a project's `.pi` folder only once it is trusted, and so does pier.
        if (trust === 'ask' || trust === 'declined') return { workflows: [], triggers: [], problems: [] }
        const dir = path.join(project, WORKFLOWS_DIR)
        const names = (yield* fs.readDirectory(dir).pipe(Effect.orElseSucceed((): readonly string[] => []))).filter(
          (name) => name.endsWith('.ts') && !name.endsWith('.d.ts'),
        )
        const files = yield* Effect.forEach(names, (name) =>
          Effect.map(mtimeOf(path.join(dir, name)), (mtime) => ({ file: path.join(dir, name), mtime })),
        )
        const workflows = yield* Effect.forEach(
          files.flatMap(({ file, mtime }) => (Option.isSome(mtime) ? [{ file, mtime: mtime.value }] : [])),
          ({ file, mtime }) => workflowOf(project, file, mtime),
          { concurrency: 4 },
        )
        const text = yield* fs.readFileString(path.join(project, TRIGGERS_FILE)).pipe(Effect.option)
        if (Option.isNone(text)) return { workflows, triggers: [], problems: [] }
        const decoded = decodeTriggersFile(text.value)
        if (Result.isFailure(decoded)) {
          return {
            workflows,
            triggers: [],
            problems: [{ file: path.join(project, TRIGGERS_FILE), message: decoded.failure.message }],
          }
        }
        const found = triggersOf(project, decoded.success, new Set(workflows.map((def) => def.name)), timezone)
        return { workflows, ...found }
      })

      const scan = Effect.gen(function* () {
        const pier = yield* state.get
        const scanned = yield* Effect.forEach(pier.projects, scanProject, { concurrency: 4 })
        const next: Definitions = {
          workflows: new Map(scanned.flatMap((project) => project.workflows).map((def) => [def.id, def])),
          triggers: scanned.flatMap((project) => project.triggers),
          problems: scanned.flatMap((project) => project.problems),
          workspaces: new Map(
            pier.projects.map((project) => [
              project,
              { path: project, name: nameOf(project), color: colorOf(pier.projects, project) },
            ]),
          ),
        }
        yield* SubscriptionRef.update(ref, (previous) =>
          previous !== null && signature(previous) === signature(next) ? previous : next,
        )
      })

      yield* Stream.merge(state.changes, Stream.tick('3 seconds')).pipe(
        Stream.debounce('100 millis'),
        Stream.runForEach(() =>
          scan.pipe(Effect.catchCause((cause) => Effect.logWarning('Could not scan workflows', cause))),
        ),
        Effect.forkScoped,
      )

      const definitions = SubscriptionRef.changes(ref).pipe(
        Stream.filter((value): value is Definitions => value !== null),
        Stream.changes,
      )

      return Registry.of({
        definitions,
        current: Stream.runHead(definitions).pipe(Effect.flatMap(Effect.fromOption), Effect.orDie),
        timezone,
      })
    }),
  )
}

/** What tells two scans apart; the parsed crons are left out, since their expressions say the same. */
function signature(definitions: Definitions): string {
  return JSON.stringify({
    workflows: [...definitions.workflows.values()],
    triggers: definitions.triggers.map(({ source, ...rest }) => ({
      ...rest,
      source: source._tag === 'Cron' ? { expression: source.expression, timezone: source.timezone } : source,
    })),
    problems: definitions.problems,
    workspaces: [...definitions.workspaces.values()],
  })
}
