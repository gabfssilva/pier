import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { ProjectColor, ThreadId } from './model.ts'

/** A workflow file, by its absolute path: `<project>/.pi/workflows/<name>.ts`. */
export const WorkflowId = Schema.String.pipe(Schema.brand('WorkflowId'))
export type WorkflowId = typeof WorkflowId.Type

/** A trigger of a project's `.pi/triggers.json`: `<project>#<name>`. */
export const TriggerId = Schema.String.pipe(Schema.brand('TriggerId'))
export type TriggerId = typeof TriggerId.Type

export const WorkflowRunId = Schema.String.pipe(Schema.brand('WorkflowRunId'))
export type WorkflowRunId = typeof WorkflowRunId.Type

export const Workspace = Schema.Struct({ path: Schema.String, name: Schema.String, color: ProjectColor })
export type Workspace = typeof Workspace.Type

/** Limits a run stops at; null where the definition sets none. */
export const Budget = Schema.Struct({
  minutes: Schema.NullOr(Schema.Number),
  tokens: Schema.NullOr(Schema.Number),
  /** pi turns: one model response and the tool calls it made. */
  turns: Schema.NullOr(Schema.Number),
})
export type Budget = typeof Budget.Type

export const BadgeTone = Schema.Literals(['neutral', 'working', 'needs', 'done', 'failed'])
export type BadgeTone = typeof BadgeTone.Type

export const RowStatus = Schema.Literals(['queued', 'running', 'needs-you', 'done', 'failed'])
export type RowStatus = typeof RowStatus.Type

/** A child thread a step started. */
export const StepRow = Schema.Struct({
  id: Schema.String,
  label: Schema.String,
  status: RowStatus,
  /** What the row says on its right: its progress, or the outcome the workflow marked. */
  note: Schema.NullOr(Schema.String),
  /** An outcome the workflow marked as a badge instead of a note. */
  badge: Schema.NullOr(Schema.Struct({ text: Schema.String, tone: BadgeTone })),
  threadId: Schema.NullOr(ThreadId),
  /** The display name of the model the thread asked for; null for pi's default. */
  model: Schema.NullOr(Schema.String),
})
export type StepRow = typeof StepRow.Type

export const StepStatus = Schema.Literals(['pending', 'running', 'needs-you', 'done', 'failed', 'skipped'])
export type StepStatus = typeof StepStatus.Type

export const AskState = Schema.Struct({
  approve: Schema.String,
  skip: Schema.String,
  answer: Schema.NullOr(Schema.Literals(['approved', 'skipped'])),
  /** Unix milliseconds. */
  answeredAt: Schema.NullOr(Schema.Number),
})
export type AskState = typeof AskState.Type

/** One node of a run's flow: a step, or an ask that waits for the user. */
export const WorkflowStep = Schema.Struct({
  title: Schema.String,
  kind: Schema.Literals(['step', 'ask']),
  /** The line under the title: what the step does, then what it reports while it runs and when it ends; text in
   * backticks shows as code. */
  note: Schema.NullOr(Schema.String),
  /** The workflow declared that the step starts threads, so its rows have room before they exist. */
  threads: Schema.Boolean,
  status: StepStatus,
  startedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
  rows: Schema.Array(StepRow),
  ask: Schema.NullOr(AskState),
})
export type WorkflowStep = typeof WorkflowStep.Type

export const RunStatus = Schema.Literals(['running', 'needs-you', 'done', 'failed'])
export type RunStatus = typeof RunStatus.Type

/** What started a run, as its first node shows it. */
export const RunOrigin = Schema.Struct({
  /** `Branch pushed`, `Run now`. */
  title: Schema.String,
  /** The event's subject on the node's right: a branch, a file, a command's arguments. */
  detail: Schema.NullOr(Schema.String),
  /** The line under the title: where the event came from; text in backticks shows as code. */
  source: Schema.NullOr(Schema.String),
  /** `Started 14:02 by …`. */
  by: Schema.String,
})
export type RunOrigin = typeof RunOrigin.Type

export const WorkflowRun = Schema.Struct({
  id: WorkflowRunId,
  workflowId: WorkflowId,
  workflow: Schema.String,
  /** `#14`: runs of a workflow are numbered from 1. */
  number: Schema.Number,
  workspace: Workspace,
  /** The folder the workflow ran in. */
  cwd: Schema.String,
  origin: RunOrigin,
  status: RunStatus,
  startedAt: Schema.Number,
  endedAt: Schema.NullOr(Schema.Number),
  /** What the workflow returned, for the run's line in the history. */
  summary: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
  /** The title of the step that failed. */
  failedAt: Schema.NullOr(Schema.String),
  /** Tokens and US dollars of the threads the run started. */
  usage: Schema.Struct({ tokens: Schema.Number, cost: Schema.Number }),
  budget: Budget,
  steps: Schema.Array(WorkflowStep),
})
export type WorkflowRun = typeof WorkflowRun.Type

/** A run as a line of a history. */
export const RunLine = Schema.Struct({
  id: WorkflowRunId,
  number: Schema.Number,
  status: RunStatus,
  /** `2 confirmed`, `Failed at Verify`. */
  line: Schema.String,
  startedAt: Schema.Number,
})
export type RunLine = typeof RunLine.Type

export const Workflow = Schema.Struct({
  id: WorkflowId,
  name: Schema.String,
  workspace: Workspace,
  /** The file relative to its project: `.pi/workflows/review-changes.ts`. */
  source: Schema.String,
  /** The steps the file declares, as a run that has not started shows them. */
  outline: Schema.Array(WorkflowStep),
  budget: Budget,
  /** Why the file could not be loaded; it cannot run until that is fixed. */
  error: Schema.NullOr(Schema.String),
  /** Newest first. */
  runs: Schema.Array(RunLine),
})
export type Workflow = typeof Workflow.Type

/** Where a trigger's events come from. */
export const TriggerSource = Schema.TaggedUnion({
  Cron: {
    expression: Schema.String,
    /** `Every day at 07:30`. */
    schedule: Schema.String,
  },
  /** A branch pushed: pier watches the remote-tracking refs; it installs no git hooks. */
  Git: { watching: Schema.String },
  Webhook: {
    name: Schema.String,
    /** The path with its secret, which a caller POSTs to wherever the host is reachable. */
    path: Schema.String,
    /** Whether the latest delivery carried a valid signature; null before the first one. */
    signed: Schema.NullOr(Schema.Boolean),
  },
  File: {
    glob: Schema.String,
    /** The file whose change fired the latest run, relative to the project. */
    changed: Schema.NullOr(Schema.String),
  },
  /** A thread's run ended. */
  Settled: {},
  /** A slash command typed in any thread. */
  Command: { name: Schema.String },
})
export type TriggerSource = typeof TriggerSource.Type

export const TriggerAction = Schema.TaggedUnion({
  Prompt: { text: Schema.String },
  Workflow: { id: WorkflowId, name: Schema.String },
})
export type TriggerAction = typeof TriggerAction.Type

export const MissedRuns = Schema.Literals(['skip', 'wake'])
export type MissedRuns = typeof MissedRuns.Type

export const TriggerRunStatus = Schema.Literals(['running', 'needs-you', 'done', 'failed', 'missed', 'skipped'])
export type TriggerRunStatus = typeof TriggerRunStatus.Type

/** One time a trigger fired, or should have. */
export const TriggerRun = Schema.Struct({
  id: Schema.String,
  /** Unix milliseconds: when it was due (cron) or when its event came. */
  at: Schema.Number,
  startedAt: Schema.NullOr(Schema.Number),
  endedAt: Schema.NullOr(Schema.Number),
  status: TriggerRunStatus,
  /** Why it was missed, skipped or failed. */
  reason: Schema.NullOr(Schema.String),
  threadId: Schema.NullOr(ThreadId),
  runId: Schema.NullOr(WorkflowRunId),
})
export type TriggerRun = typeof TriggerRun.Type

export const Trigger = Schema.Struct({
  id: TriggerId,
  name: Schema.String,
  source: TriggerSource,
  action: TriggerAction,
  /** Where the runs happen; null for a command, which runs in the folder of the thread it was typed in. */
  workspace: Schema.NullOr(Workspace),
  enabled: Schema.Boolean,
  missedRuns: MissedRuns,
  loopGuard: Schema.Boolean,
  budget: Budget,
  /** The IANA zone cron times are in. */
  timezone: Schema.String,
  /** Unix milliseconds of the next three cron times; empty for other sources and while paused. */
  nextRuns: Schema.Array(Schema.Number),
  /** Newest first. */
  runs: Schema.Array(TriggerRun),
})
export type Trigger = typeof Trigger.Type

/** A definition file pier could not read. */
export const DefinitionProblem = Schema.Struct({ file: Schema.String, message: Schema.String })
export type DefinitionProblem = typeof DefinitionProblem.Type

export const WorkflowsBoard = Schema.Struct({
  workflows: Schema.Array(Workflow),
  triggers: Schema.Array(Trigger),
  problems: Schema.Array(DefinitionProblem),
  /** Workflow runs and prompt runs that are working or waiting for the user. */
  running: Schema.Number,
})
export type WorkflowsBoard = typeof WorkflowsBoard.Type

export class WorkflowError extends Schema.TaggedError<WorkflowError>()('WorkflowError', {
  message: Schema.String,
}) {}

/** Workflows and their triggers (Workflows and Schedules boards). */
export class WorkflowsRpcs extends RpcGroup.make(
  Rpc.make('WatchWorkflows', { success: WorkflowsBoard, stream: true }),
  Rpc.make('WatchWorkflowRun', {
    payload: { runId: WorkflowRunId },
    success: WorkflowRun,
    error: WorkflowError,
    stream: true,
  }),
  Rpc.make('RunWorkflow', { payload: { workflowId: WorkflowId }, success: WorkflowRunId, error: WorkflowError }),
  /** Run now: fires the trigger as if its event came. */
  Rpc.make('RunTrigger', { payload: { triggerId: TriggerId }, error: WorkflowError }),
  Rpc.make('SetTriggerEnabled', { payload: { triggerId: TriggerId, enabled: Schema.Boolean }, error: WorkflowError }),
  Rpc.make('SetMissedRuns', { payload: { triggerId: TriggerId, policy: MissedRuns }, error: WorkflowError }),
  Rpc.make('SetLoopGuard', { payload: { triggerId: TriggerId, enabled: Schema.Boolean }, error: WorkflowError }),
  /** Answers the ask at `step` of a run. */
  Rpc.make('AnswerWorkflowAsk', {
    payload: { runId: WorkflowRunId, step: Schema.Number, approved: Schema.Boolean },
    error: WorkflowError,
  }),
  /** Opens the workflow file in the Mac's default app for it. */
  Rpc.make('OpenWorkflowSource', { payload: { workflowId: WorkflowId }, error: WorkflowError }),
) {}
