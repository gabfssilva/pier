import type { Budget, DefinitionProblem, MissedRuns, ModelRef, PermissionMode, ThinkingLevel } from '@pier/protocol'
import {
  PermissionMode as PermissionModeSchema,
  ThinkingLevel as ThinkingLevelSchema,
  TriggerId,
  WorkflowId,
} from '@pier/protocol'
import { Cron, Result, Schema } from 'effect'
import type { DeclaredStep, Exports } from './wire.ts'

/** Where a project keeps its triggers and its workflows, relative to the project. */
export const TRIGGERS_FILE = '.pi/triggers.json'
export const WORKFLOWS_DIR = '.pi/workflows'

/** A trigger's event source, as `.pi/triggers.json` writes it under `on`. */
export const SourceDefinition = Schema.Union([
  Schema.Struct({ cron: Schema.String, timezone: Schema.optionalKey(Schema.String) }),
  Schema.Struct({ git: Schema.Literal('push') }),
  Schema.Struct({ webhook: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9._-]+$/)) }),
  Schema.Struct({ file: Schema.NonEmptyString }),
  Schema.Struct({ event: Schema.Literal('settled') }),
  Schema.Struct({ command: Schema.String.check(Schema.isPattern(/^\/?[A-Za-z0-9:_-]+$/)) }),
])
export type SourceDefinition = typeof SourceDefinition.Type

/** `.pi/triggers.json`: each trigger starts a prompt or a workflow of the same project. */
export const TriggersFile = Schema.Struct({
  triggers: Schema.Array(
    Schema.Struct({
      name: Schema.NonEmptyString,
      on: SourceDefinition,
      prompt: Schema.optionalKey(Schema.NonEmptyString),
      /** A workflow's file name in `.pi/workflows`, without `.ts`. */
      workflow: Schema.optionalKey(Schema.NonEmptyString),
      /** `provider/id` of the prompt's thread. */
      model: Schema.optionalKey(Schema.String),
      level: Schema.optionalKey(ThinkingLevelSchema),
      permission: Schema.optionalKey(PermissionModeSchema),
      budget: Schema.optionalKey(
        Schema.Struct({
          minutes: Schema.optionalKey(Schema.Number),
          tokens: Schema.optionalKey(Schema.Number),
          turns: Schema.optionalKey(Schema.Number),
        }),
      ),
      /** The defaults of the settings the Triggers tab changes; the tab's choice wins once made. */
      missedRuns: Schema.optionalKey(Schema.Literals(['skip', 'wake'])),
      loopGuard: Schema.optionalKey(Schema.Boolean),
    }),
  ),
})
export type TriggersFile = typeof TriggersFile.Type

export const decodeTriggersFile = Schema.decodeUnknownResult(Schema.fromJsonString(TriggersFile))

export type Source =
  | { readonly _tag: 'Cron'; readonly expression: string; readonly cron: Cron.Cron; readonly timezone: string }
  | { readonly _tag: 'Git' }
  | { readonly _tag: 'Webhook'; readonly name: string }
  | { readonly _tag: 'File'; readonly glob: string }
  | { readonly _tag: 'Settled' }
  | { readonly _tag: 'Command'; readonly name: string }

export type Action =
  | {
      readonly _tag: 'Prompt'
      readonly text: string
      readonly model: ModelRef | null
      readonly level: ThinkingLevel | null
      readonly permission: PermissionMode
    }
  | { readonly _tag: 'Workflow'; readonly id: WorkflowId; readonly name: string }

export type TriggerDefinition = {
  readonly id: TriggerId
  readonly name: string
  readonly project: string
  readonly source: Source
  readonly action: Action
  readonly budget: Budget
  readonly missedRuns: MissedRuns
  readonly loopGuard: boolean
}

export type WorkflowDefinition = {
  readonly id: WorkflowId
  readonly name: string
  readonly project: string
  readonly exports: Exports
  /** Why the file could not be described; it cannot run until that is fixed. */
  readonly error: string | null
}

/**
 * The triggers of a project's `.pi/triggers.json`, with what is wrong in it. A trigger whose workflow is not among
 * `workflows` (names of `.pi/workflows/*.ts`) or whose cron does not parse is left out and reported.
 */
export function triggersOf(
  project: string,
  file: TriggersFile,
  workflows: ReadonlySet<string>,
  timezone: string,
): { readonly triggers: readonly TriggerDefinition[]; readonly problems: readonly DefinitionProblem[] } {
  const where = `${project}/${TRIGGERS_FILE}`
  const results = file.triggers.map((entry, index): Result.Result<TriggerDefinition, string> => {
    if (file.triggers.findIndex((other) => other.name === entry.name) !== index) {
      return Result.fail(`Two triggers are named ${entry.name}`)
    }
    const source = sourceOf(entry.on, timezone)
    if (Result.isFailure(source)) return Result.fail(`${entry.name}: ${source.failure}`)
    const action = actionOf(entry, project, workflows)
    if (Result.isFailure(action)) return Result.fail(`${entry.name}: ${action.failure}`)
    return Result.succeed({
      id: TriggerId.make(`${project}#${entry.name}`),
      name: entry.name,
      project,
      source: source.success,
      action: action.success,
      budget: {
        minutes: entry.budget?.minutes ?? null,
        tokens: entry.budget?.tokens ?? null,
        turns: entry.budget?.turns ?? null,
      },
      missedRuns: entry.missedRuns ?? 'skip',
      loopGuard: entry.loopGuard ?? true,
    })
  })
  return {
    triggers: results.flatMap((result) => (Result.isSuccess(result) ? [result.success] : [])),
    problems: results.flatMap((result) => (Result.isFailure(result) ? [{ file: where, message: result.failure }] : [])),
  }
}

export function workflowIdOf(project: string, name: string): WorkflowId {
  return WorkflowId.make(`${project}/${WORKFLOWS_DIR}/${name}.ts`)
}

/** `provider/id`, split at the first slash. */
export function parseModel(value: string): ModelRef | null {
  const slash = value.indexOf('/')
  return slash <= 0 || slash === value.length - 1
    ? null
    : { provider: value.slice(0, slash), id: value.slice(slash + 1) }
}

/** A run's limits from what a workflow file exports. */
export function workflowBudget(exports: Exports): Budget {
  return { minutes: exports.budget?.minutes ?? null, tokens: exports.budget?.tokens ?? null, turns: null }
}

export function stepTitle(step: DeclaredStep): string {
  return 'ask' in step ? step.ask : step.title
}

function sourceOf(on: SourceDefinition, timezone: string): Result.Result<Source, string> {
  if ('cron' in on) {
    const zone = on.timezone ?? timezone
    return Result.match(Cron.parse(on.cron, zone), {
      onFailure: (error) => Result.fail(`${error.message}: ${on.cron}`),
      onSuccess: (cron) => Result.succeed({ _tag: 'Cron', expression: on.cron.trim(), cron, timezone: zone }),
    })
  }
  if ('git' in on) return Result.succeed({ _tag: 'Git' })
  if ('webhook' in on) return Result.succeed({ _tag: 'Webhook', name: on.webhook })
  if ('file' in on) return Result.succeed({ _tag: 'File', glob: on.file })
  if ('event' in on) return Result.succeed({ _tag: 'Settled' })
  return Result.succeed({ _tag: 'Command', name: on.command.replace(/^\//, '') })
}

function actionOf(
  entry: TriggersFile['triggers'][number],
  project: string,
  workflows: ReadonlySet<string>,
): Result.Result<Action, string> {
  if (entry.prompt !== undefined && entry.workflow !== undefined) return Result.fail('set prompt or workflow, not both')
  if (entry.workflow !== undefined) {
    return workflows.has(entry.workflow)
      ? Result.succeed({ _tag: 'Workflow', id: workflowIdOf(project, entry.workflow), name: entry.workflow })
      : Result.fail(`there is no ${WORKFLOWS_DIR}/${entry.workflow}.ts`)
  }
  if (entry.prompt === undefined) return Result.fail('set a prompt or a workflow')
  const model = entry.model === undefined ? null : parseModel(entry.model)
  if (entry.model !== undefined && model === null) return Result.fail(`${entry.model} is not provider/id`)
  return Result.succeed({
    _tag: 'Prompt',
    text: entry.prompt,
    model,
    level: entry.level ?? null,
    permission: entry.permission ?? 'ask',
  })
}
