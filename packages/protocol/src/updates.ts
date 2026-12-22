import { Schema } from 'effect'
import { Rpc, RpcGroup } from 'effect/rpc'
import { ThreadId } from './model.ts'

/** A step of an update. `took` is in milliseconds once the step ends; `progress` is the fraction of a download. */
export const UpdateStep = Schema.Struct({
  state: Schema.Literals(['queued', 'live', 'done', 'failed']),
  took: Schema.NullOr(Schema.Number),
  progress: Schema.NullOr(Schema.Number),
})
export type UpdateStep = typeof UpdateStep.Type

export const UpdateOutcome = Schema.TaggedUnion({
  Running: {},
  Installed: { took: Schema.Number },
  Failed: { message: Schema.String },
})
export type UpdateOutcome = typeof UpdateOutcome.Type

export const UpdateSteps = Schema.Struct({
  check: UpdateStep,
  download: UpdateStep,
  verify: UpdateStep,
  install: UpdateStep,
})
export type UpdateSteps = typeof UpdateSteps.Type

/** One update from `from` to `to`: checking, downloading, verifying and installing to `target`. */
export const UpdateRun = Schema.Struct({
  from: Schema.String,
  to: Schema.String,
  /** Where the new version goes, as the board shows it: `releases/1.9.0`, `~/Applications/pier.app`. */
  target: Schema.String,
  steps: UpdateSteps,
  outcome: UpdateOutcome,
})
export type UpdateRun = typeof UpdateRun.Type

export const ThreadRef = Schema.Struct({ id: ThreadId, title: Schema.String })
export type ThreadRef = typeof ThreadRef.Type

export const PiUpdates = Schema.Struct({
  /** The pi new threads start on. */
  version: Schema.String,
  /** The newest pi, when a check reached pi.dev. */
  latest: Schema.NullOr(Schema.String),
  run: Schema.NullOr(UpdateRun),
  /** Threads that were working when the last update installed; they finish on the version they started on. */
  finishing: Schema.Array(ThreadRef),
  /** The previous release pi keeps, which pier falls back to when the new one can't run its threads. */
  fallback: Schema.NullOr(Schema.Struct({ version: Schema.String, target: Schema.String })),
  /** Why pier can't update this pi, or null. */
  blocked: Schema.NullOr(Schema.String),
})
export type PiUpdates = typeof PiUpdates.Type

export const PierUpdates = Schema.Struct({
  /** The pier the host runs. */
  version: Schema.String,
  /** The newest pier, when a check reached the registry. */
  latest: Schema.NullOr(Schema.String),
  run: Schema.NullOr(UpdateRun),
  /** Why pier can't update itself here, or null. */
  blocked: Schema.NullOr(Schema.String),
})
export type PierUpdates = typeof PierUpdates.Type

/** What else a pi update brings along. */
export const UpdateOptions = Schema.Struct({ packages: Schema.Boolean, catalog: Schema.Boolean })
export type UpdateOptions = typeof UpdateOptions.Type

/** What the sidebar's update card says until the Updates page is seen. */
export const UpdateNotice = Schema.TaggedUnion({
  /** pi updated itself; new threads start on it. */
  PiReady: { version: Schema.String },
  /** A newer pier is out. */
  PierAvailable: { version: Schema.String },
  /** pier updated; the host restarts on it once no thread is working. */
  PierReady: { version: Schema.String },
})
export type UpdateNotice = typeof UpdateNotice.Type

export const Updates = Schema.Struct({
  pi: PiUpdates,
  pier: PierUpdates,
  options: UpdateOptions,
  notice: Schema.NullOr(UpdateNotice),
})
export type Updates = typeof Updates.Type

/** An update could not start; a failure while it runs is the run's outcome instead. */
export class UpdateError extends Schema.TaggedError<UpdateError>()('UpdateError', {
  message: Schema.String,
}) {}

/** Updates of pi and pier (Updates board). */
export class UpdatesRpcs extends RpcGroup.make(
  Rpc.make('WatchUpdates', { success: Updates, stream: true }),
  /** Asks pi.dev and the registry for newer versions now. */
  Rpc.make('CheckUpdates'),
  /** Starts updating pi; the run shows in `WatchUpdates`. */
  Rpc.make('UpdatePi', { error: UpdateError }),
  /** Starts updating pier: the pi package, then the matching pier.app. */
  Rpc.make('UpdatePier', { error: UpdateError }),
  Rpc.make('SetUpdateOptions', { payload: { options: UpdateOptions }, error: UpdateError }),
  /** The Updates page was seen, so the sidebar card goes away. */
  Rpc.make('SeeUpdates', { error: UpdateError }),
) {}

/** Whether version `a` is newer than `b`, comparing dotted numbers; a pre-release suffix sorts before its release. */
export function isNewer(a: string, b: string): boolean {
  const [left, right] = [parse(a), parse(b)]
  const length = Math.max(left.numbers.length, right.numbers.length)
  for (let index = 0; index < length; index++) {
    const difference = (left.numbers[index] ?? 0) - (right.numbers[index] ?? 0)
    if (difference !== 0) return difference > 0
  }
  if (left.pre === right.pre) return false
  if (left.pre === null) return true
  if (right.pre === null) return false
  return left.pre > right.pre
}

function parse(version: string): { readonly numbers: readonly number[]; readonly pre: string | null } {
  const [core = '', ...pre] = version.trim().replace(/^v/, '').split('-')
  return {
    numbers: core.split('.').map((part) => Number.parseInt(part, 10) || 0),
    pre: pre.length === 0 ? null : pre.join('-'),
  }
}
