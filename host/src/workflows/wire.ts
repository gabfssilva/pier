import { BadgeTone, PermissionMode, ThinkingLevel } from '@pier/protocol'
import { Option, Result, Schema } from 'effect'

// The JSON lines a workflow runner process and the host exchange. The runner writes `{"pier": message}` lines on stdout,
// so anything else a workflow prints there is ignored; the host writes bare messages on its stdin.

/** What started a run, as the workflow sees it in `wf.event`. */
export const WorkflowEvent = Schema.TaggedUnion({
  Manual: {},
  Cron: { scheduledAt: Schema.Number },
  Git: { branch: Schema.String, remote: Schema.String, sha: Schema.String },
  Webhook: { name: Schema.String, body: Schema.Unknown, headers: Schema.Record(Schema.String, Schema.String) },
  File: { path: Schema.String },
  Settled: { threadId: Schema.String, title: Schema.String, status: Schema.Literals(['done', 'failed']) },
  Command: { name: Schema.String, args: Schema.String, threadId: Schema.NullOr(Schema.String) },
})
export type WorkflowEvent = typeof WorkflowEvent.Type

/** A step the file declares in `export const steps`. */
export const DeclaredStep = Schema.Union([
  Schema.Struct({
    title: Schema.NonEmptyString,
    detail: Schema.optionalKey(Schema.String),
    threads: Schema.optionalKey(Schema.Boolean),
  }),
  Schema.Struct({ ask: Schema.NonEmptyString, detail: Schema.optionalKey(Schema.String) }),
])
export type DeclaredStep = typeof DeclaredStep.Type

export const DeclaredBudget = Schema.Struct({
  minutes: Schema.optionalKey(Schema.Number),
  tokens: Schema.optionalKey(Schema.Number),
})
export type DeclaredBudget = typeof DeclaredBudget.Type

/** A workflow file's named exports. */
export const Exports = Schema.Struct({
  steps: Schema.optionalKey(Schema.Array(DeclaredStep)),
  budget: Schema.optionalKey(DeclaredBudget),
  /** How many of the run's threads may work at once. */
  concurrency: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
})
export type Exports = typeof Exports.Type

export const RunnerMessage = Schema.TaggedUnion({
  /** The file's exports, sent first in both modes. */
  Describe: { exports: Exports },
  StepStart: { title: Schema.String },
  StepNote: { title: Schema.String, text: Schema.String },
  StepEnd: { title: Schema.String, error: Schema.NullOr(Schema.String) },
  /** Starts a thread for a row of the step `step`; the host answers with `ThreadEnded` under the same `id`. */
  Thread: {
    id: Schema.String,
    step: Schema.String,
    label: Schema.String,
    prompt: Schema.String,
    /** `provider/id`. */
    model: Schema.NullOr(Schema.String),
    level: Schema.NullOr(ThinkingLevel),
    permission: Schema.NullOr(PermissionMode),
    cwd: Schema.NullOr(Schema.String),
    /** What the row says while its thread works. */
    working: Schema.NullOr(Schema.String),
  },
  /** The outcome of a row: a note, or a badge when `tone` is set. */
  Mark: { id: Schema.String, text: Schema.String, tone: Schema.NullOr(BadgeTone) },
  Ask: {
    id: Schema.String,
    title: Schema.String,
    detail: Schema.NullOr(Schema.String),
    approve: Schema.String,
    skip: Schema.String,
  },
  Done: { summary: Schema.NullOr(Schema.String) },
  Failed: { error: Schema.String, step: Schema.NullOr(Schema.String) },
})
export type RunnerMessage = typeof RunnerMessage.Type

export const HostMessage = Schema.TaggedUnion({
  Start: { event: WorkflowEvent, cwd: Schema.String, project: Schema.String },
  ThreadStarted: { id: Schema.String, threadId: Schema.String },
  ThreadEnded: { id: Schema.String, text: Schema.String, error: Schema.NullOr(Schema.String) },
  Answer: { id: Schema.String, approved: Schema.Boolean },
})
export type HostMessage = typeof HostMessage.Type

/** Trigger commands: the commands the pi extension registers, in pier's folder, since pi loads extensions before the host can answer. */
export const COMMANDS_FILE = 'workflows/commands.json'

export const CommandList = Schema.Array(Schema.Struct({ name: Schema.String, description: Schema.String }))

const RunnerLine = Schema.fromJsonString(Schema.Struct({ pier: RunnerMessage }))

/** The message of a runner's stdout line; the line itself fails, as anything else the workflow printed. */
export function decodeRunnerLine(line: string): Result.Result<RunnerMessage, string> {
  return Result.fromOption(
    Option.map(Schema.decodeUnknownOption(RunnerLine)(line), (decoded) => decoded.pier),
    () => line,
  )
}

export const encodeHostMessage = Schema.encodeSync(Schema.fromJsonString(HostMessage))

export const decodeHostLine = Schema.decodeUnknownOption(Schema.fromJsonString(HostMessage))
