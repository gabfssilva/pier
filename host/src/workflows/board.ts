import type {
  Budget,
  Trigger,
  TriggerRun,
  TriggerSource,
  Workflow,
  WorkflowRun,
  WorkflowsBoard,
  Workspace,
} from '@pier/protocol'
import { colorOf, nameOf } from '../sidebar.ts'
import { describeCron, nextRuns } from './cron.ts'
import type { Source, TriggerDefinition } from './definitions.ts'
import { WORKFLOWS_DIR, workflowBudget } from './definitions.ts'
import { GIT_WATCHING, hookPath } from './events.ts'
import type { Definitions } from './Registry.ts'
import { lineOf, outlineOf } from './run.ts'
import type { StoreData, TriggerState } from './Store.ts'

const NEXT_RUNS = 3

/** The Workflows and Triggers tabs from the definitions and what pier recorded about them. */
export function buildBoard(definitions: Definitions, data: StoreData, timezone: string, now: number): WorkflowsBoard {
  const workspace = (project: string): Workspace =>
    definitions.workspaces.get(project) ?? { path: project, name: nameOf(project), color: colorOf([], project) }
  const order = [...definitions.workspaces.keys()]
  // Runs are kept newest first, so a workflow's first line is its latest run.
  const latest = (workflow: Workflow) => workflow.runs[0]?.startedAt ?? 0

  const workflows = [...definitions.workflows.values()]
    .map(
      (definition): Workflow => ({
        id: definition.id,
        name: definition.name,
        workspace: workspace(definition.project),
        source: `${WORKFLOWS_DIR}/${definition.name}.ts`,
        outline: outlineOf(definition.exports.steps ?? []),
        budget: workflowBudget(definition.exports),
        error: definition.error,
        runs: data.runs.filter((run) => run.workflowId === definition.id).map(lineOf),
      }),
    )
    .toSorted(
      (a, b) =>
        latest(b) - latest(a) ||
        order.indexOf(a.workspace.path) - order.indexOf(b.workspace.path) ||
        a.name.localeCompare(b.name),
    )

  const runsById = new Map(data.runs.map((run) => [run.id, run]))
  const triggers = definitions.triggers.toSorted(bySource).flatMap((definition): readonly Trigger[] => {
    const state = data.triggers[definition.id]
    if (state === undefined) return []
    const action = definition.action
    // A workflow run stops at the workflow's budget, so that is the one its triggers show.
    const exports = action._tag === 'Workflow' ? definitions.workflows.get(action.id)?.exports : undefined
    const budget = exports === undefined ? definition.budget : workflowBudget(exports)
    return [triggerOf(definition, budget, state, runsById, workspace, timezone, now)]
  })

  const running =
    data.runs.filter((run) => run.status === 'running' || run.status === 'needs-you').length +
    triggers.flatMap((trigger) =>
      trigger.runs.filter((run) => run.runId === null && (run.status === 'running' || run.status === 'needs-you')),
    ).length

  return { workflows, triggers, problems: definitions.problems, running }
}

function triggerOf(
  definition: TriggerDefinition,
  budget: Budget,
  state: TriggerState,
  runs: ReadonlyMap<string, WorkflowRun>,
  workspace: (project: string) => Workspace,
  timezone: string,
  now: number,
): Trigger {
  const source = definition.source
  const action = definition.action
  return {
    id: definition.id,
    name: definition.name,
    source: sourceOf(source, state),
    action:
      action._tag === 'Prompt'
        ? { _tag: 'Prompt', text: action.text }
        : { _tag: 'Workflow', id: action.id, name: action.name },
    workspace: source._tag === 'Command' ? null : workspace(definition.project),
    enabled: state.enabled,
    missedRuns: state.missedRuns ?? definition.missedRuns,
    loopGuard: state.loopGuard ?? definition.loopGuard,
    budget,
    timezone: source._tag === 'Cron' ? source.timezone : timezone,
    nextRuns: source._tag === 'Cron' && state.enabled ? nextRuns(source.cron, now, NEXT_RUNS) : [],
    runs: state.runs.map((run) => withWorkflowStatus(run, runs)),
  }
}

const SOURCE_ORDER: readonly Source['_tag'][] = ['Cron', 'Git', 'Webhook', 'File', 'Settled', 'Command']

/** Triggers by kind; schedules by the time of day they first run, as a day's agenda. */
function bySource(a: TriggerDefinition, b: TriggerDefinition): number {
  return (
    SOURCE_ORDER.indexOf(a.source._tag) - SOURCE_ORDER.indexOf(b.source._tag) ||
    minuteOfDay(a.source) - minuteOfDay(b.source) ||
    a.name.localeCompare(b.name)
  )
}

/** An empty set in a cron field means every value, so it counts as its first. */
function minuteOfDay(source: Source): number {
  if (source._tag !== 'Cron') return 0
  const first = (values: ReadonlySet<number>) => (values.size === 0 ? 0 : Math.min(...values))
  return first(source.cron.hours) * 60 + first(source.cron.minutes)
}

function sourceOf(source: Source, state: TriggerState): TriggerSource {
  switch (source._tag) {
    case 'Cron':
      return { _tag: 'Cron', expression: source.expression, schedule: describeCron(source.expression) }
    case 'Git':
      return { _tag: 'Git', watching: GIT_WATCHING }
    case 'Webhook':
      return { _tag: 'Webhook', name: source.name, path: hookPath(state.secret, source.name), signed: state.signed }
    case 'File':
      return { _tag: 'File', glob: source.glob, changed: state.changed }
    case 'Settled':
      return { _tag: 'Settled' }
    case 'Command':
      return { _tag: 'Command', name: source.name }
  }
}

/** A trigger run that started a workflow is as far along as the workflow run, which may wait for the user. */
function withWorkflowStatus(run: TriggerRun, runs: ReadonlyMap<string, WorkflowRun>): TriggerRun {
  const workflow = run.runId === null ? undefined : runs.get(run.runId)
  return workflow !== undefined && run.status === 'running' && workflow.status === 'needs-you'
    ? { ...run, status: 'needs-you' }
    : run
}
