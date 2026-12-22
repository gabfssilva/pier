import type { UpdateNotice, UpdateRun, UpdateStep, UpdateSteps } from '@pier/protocol'
import { Effect, Schedule, Stream } from 'effect'
import { HostClient } from './HostClient.ts'

/** pi's and pier's versions and updates, kept current by the host; reconnects when the host comes back. */
export const updatesAtom = HostClient.runtime.atom(
  Stream.unwrap(HostClient.use((client) => Effect.succeed(client('WatchUpdates', undefined)))).pipe(
    Stream.retry(Schedule.spaced('1 second')),
  ),
)

export const updatesCommand = {
  check: HostClient.mutation('CheckUpdates'),
  updatePi: HostClient.mutation('UpdatePi'),
  updatePier: HostClient.mutation('UpdatePier'),
  setOptions: HostClient.mutation('SetUpdateOptions'),
  see: HostClient.mutation('SeeUpdates'),
} as const

export const UPDATES_PATH = '/settings/updates'

/** What the sidebar card says about a notice. */
export function noticeTitle(notice: UpdateNotice): string {
  switch (notice._tag) {
    case 'PiReady':
      return `pi ${notice.version} is ready`
    case 'PierAvailable':
      return `pier ${notice.version} is out`
    case 'PierReady':
      return `pier ${notice.version} is installed`
  }
}

/** One line of an update's trail. */
export type StepRow = {
  readonly key: keyof UpdateSteps
  readonly state: UpdateStep['state']
  readonly label: string
  /** The install step names where the update goes, set in code. */
  readonly target: string | null
  readonly meta: string
}

const LABELS = {
  check: { live: 'Checking', done: 'Checked' },
  download: { live: 'Downloading', done: 'Downloaded' },
  verify: { live: 'Verifying', done: 'Verified' },
  install: { live: 'Installing to ', done: 'Installed to ' },
} as const satisfies Record<keyof UpdateSteps, { readonly live: string; readonly done: string }>

/** The trail of a run, as the Updates board shows it: done steps with their time, the download with its progress. */
export function stepRows(run: UpdateRun): readonly StepRow[] {
  return (['check', 'download', 'verify', 'install'] as const).map((key) => {
    const step = run.steps[key]
    const meta =
      step.state === 'done' && step.took !== null
        ? formatTook(step.took)
        : step.state === 'live' && step.progress !== null
          ? `${Math.round(step.progress * 100)}%`
          : ''
    return {
      key,
      state: step.state,
      label: step.state === 'done' ? LABELS[key].done : LABELS[key].live,
      target: key === 'install' ? run.target : null,
      meta,
    }
  })
}

/** A duration as the board writes it: `0.4s`, `6.7s`, `1m 5s`. */
export function formatTook(ms: number): string {
  if (ms < 60_000) return `${(Math.max(0, ms) / 1000).toFixed(1)}s`
  const seconds = Math.round(ms / 1000)
  return `${Math.floor(seconds / 60)}m ${seconds % 60}s`
}
