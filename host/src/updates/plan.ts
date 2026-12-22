import { isNewer, type UpdateNotice, type UpdateRun, type UpdateStep, type UpdateSteps } from '@pier/protocol'
import { PACKAGE_NAME } from './release.ts'

/**
 * What `pi update` has done so far in pi's managed install, read from its files: it stages the release with `npm ci`,
 * smoke-tests it, moves it to `releases/<version>` and points `current-version` at it.
 */
export type ManagedSnapshot = {
  /** Packages unpacked in the staged release, and how many its lockfile lists; null before staging starts. */
  readonly unpacked: number | null
  readonly locked: number | null
  /** npm links the bins last, so the staged `pi` marks the end of the download. */
  readonly stagedBin: boolean
  readonly released: boolean
}

/** The step a managed pi update is on, and the download's progress. */
export function managedPhase(snapshot: ManagedSnapshot): {
  readonly step: 'download' | 'verify' | 'install'
  readonly progress: number | null
} {
  if (snapshot.released) return { step: 'install', progress: null }
  if (snapshot.stagedBin) return { step: 'verify', progress: null }
  const progress =
    snapshot.unpacked === null || snapshot.locked === null || snapshot.locked === 0
      ? null
      : Math.min(0.99, snapshot.unpacked / snapshot.locked)
  return { step: 'download', progress }
}

/** How pier itself is installed in pi, from pi's `packages` setting. */
export type PierSource =
  | { readonly _tag: 'Npm'; readonly source: string }
  | { readonly _tag: 'Local'; readonly path: string }
  | { readonly _tag: 'None' }

/** Finds pier among pi's packages: by npm name, or as the local folder the host runs from. */
export function pierSource(
  entries: readonly string[],
  resolve: (entry: string) => string,
  packageDir: string,
): PierSource {
  const npm = entries.find((entry) => entry === `npm:${PACKAGE_NAME}` || entry.startsWith(`npm:${PACKAGE_NAME}@`))
  if (npm !== undefined) return { _tag: 'Npm', source: npm }
  const local = entries.find((entry) => !entry.includes(':') && resolve(entry) === packageDir)
  return local === undefined ? { _tag: 'None' } : { _tag: 'Local', path: packageDir }
}

/** Why pier can't update itself from where it runs, or null when it can. */
export function pierBlocked(source: PierSource, remotePackage: string): string | null {
  switch (source._tag) {
    case 'Npm':
      return null
    case 'Local':
      return source.path === remotePackage ? 'Managed by the Mac' : `Runs from ${source.path}`
    case 'None':
      return 'Not a pi package'
  }
}

/** The key under which a notice is remembered as seen. */
export function noticeKey(notice: UpdateNotice): string {
  return `${notice._tag}:${notice.version}`
}

/**
 * The sidebar card's notice once versions are known. A finished update keeps its notice until it is seen, while pi
 * still runs that version and, for pier, until the restarted host runs it; otherwise a newer pier is announced, unless
 * that one was seen.
 */
export function nextNotice(
  current: UpdateNotice | null,
  versions: { readonly pi: string; readonly pier: string; readonly pierLatest: string | null },
  seen: string | null,
): UpdateNotice | null {
  if (current?._tag === 'PiReady' && current.version === versions.pi) return current
  if (current?._tag === 'PierReady' && current.version !== versions.pier) return current
  if (versions.pierLatest === null || !isNewer(versions.pierLatest, versions.pier)) return null
  const available: UpdateNotice = { _tag: 'PierAvailable', version: versions.pierLatest }
  return noticeKey(available) === seen ? null : available
}

const QUEUED: UpdateStep = { state: 'queued', took: null, progress: null }

/** A run that has just started checking. */
export function startedRun(from: string, to: string, target: string): UpdateRun {
  return {
    from,
    to,
    target,
    steps: { check: { ...QUEUED, state: 'live' }, download: QUEUED, verify: QUEUED, install: QUEUED },
    outcome: { _tag: 'Running' },
  }
}

export type StepName = keyof UpdateSteps

/**
 * Moves a run to `step` at time `now`: the steps before it end, taking the time since each went live, `step` goes live,
 * and the ones after it wait. `began` holds when each step went live.
 */
export function advance(
  run: UpdateRun,
  step: StepName,
  progress: number | null,
  now: number,
  began: ReadonlyMap<StepName, number>,
): UpdateRun {
  const at = STEPS.indexOf(step)
  const next = (name: StepName, index: number): UpdateStep => {
    if (index > at) return QUEUED
    if (index === at) return { state: 'live', took: null, progress }
    const current = run.steps[name]
    return current.state === 'done' ? current : { state: 'done', took: now - (began.get(name) ?? now), progress: null }
  }
  return {
    ...run,
    steps: {
      check: next('check', 0),
      download: next('download', 1),
      verify: next('verify', 2),
      install: next('install', 3),
    },
  }
}

/** Ends a run: installed, with every step done, or failed at the live step with `message`. */
export function ended(
  run: UpdateRun,
  result: { readonly _tag: 'Installed'; readonly took: number } | { readonly _tag: 'Failed'; readonly message: string },
  now: number,
  began: ReadonlyMap<StepName, number>,
): UpdateRun {
  const finish = (name: StepName): UpdateStep => {
    const current = run.steps[name]
    if (current.state === 'live') {
      return result._tag === 'Installed'
        ? { state: 'done', took: now - (began.get(name) ?? now), progress: null }
        : { state: 'failed', took: null, progress: null }
    }
    return result._tag === 'Installed' && current.state === 'queued'
      ? { state: 'done', took: 0, progress: null }
      : current
  }
  return {
    ...run,
    steps: {
      check: finish('check'),
      download: finish('download'),
      verify: finish('verify'),
      install: finish('install'),
    },
    outcome: result,
  }
}

/** The steps of an update, in order. */
export const STEPS: readonly StepName[] = ['check', 'download', 'verify', 'install']
