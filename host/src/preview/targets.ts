import type { Holder, PreviewState, PreviewTarget, TargetState, ThreadId, ToolSetup } from '@pier/protocol'
import { targetLabel } from '@pier/protocol'
import type { AndroidDevice } from './android.ts'
import { androidKey } from './android.ts'
import type { ChromiumApp } from './chromium.ts'
import { AGENT_PROFILE } from './chromium.ts'
import type { SimDevice } from './simulator.ts'

export type Hold = { readonly holder: Holder; readonly threadId: ThreadId }

/** Everything the Preview tabs of all threads are drawn from. */
export type Model = {
  readonly chromium: ChromiumApp | null
  readonly safari: boolean
  readonly simulator: SimDevice | null
  /** What simulators need before they take input: AXe, while it is missing. */
  readonly simulatorSetup: ToolSetup | null
  readonly android: AndroidDevice | null
  /** Desktop app windows that can drive the built-in browser. */
  readonly bridges: number
  /** pier's folder, where thread worktrees live. */
  readonly home: string
  /** Each thread's working folder. */
  readonly folders: ReadonlyMap<ThreadId, string>
  /** By `scopeKey`. */
  readonly states: ReadonlyMap<string, TargetState>
  /** By `scopeKey`. */
  readonly holds: ReadonlyMap<string, Hold>
  readonly selected: ReadonlyMap<ThreadId, string>
}

export const EMPTY_MODEL: Model = {
  chromium: null,
  safari: false,
  simulator: null,
  simulatorSetup: null,
  android: null,
  bridges: 0,
  home: '',
  folders: new Map(),
  states: new Map(),
  holds: new Map(),
  selected: new Map(),
}

export const BUILTIN_ID = 'builtin'
export const SAFARI_ID = 'safari'

export function simulatorId(device: SimDevice): string {
  return `simulator:${device.udid}`
}

export function androidId(device: AndroidDevice): string {
  return `android:${androidKey(device)}`
}

/** The targets the picker of `threadId` offers, in its order. */
export function targetsOf(model: Model, threadId: ThreadId): readonly PreviewTarget[] {
  const { chromium, simulator, android } = model
  return [
    { _tag: 'Builtin', id: BUILTIN_ID, profile: profileOf(model.folders.get(threadId) ?? '', model.home) },
    ...(chromium === null
      ? []
      : [
          {
            _tag: 'Chromium',
            id: chromium.id,
            name: chromium.name,
            profile: chromium.isolated ? AGENT_PROFILE : null,
          } as const,
        ]),
    ...(model.safari ? [{ _tag: 'Safari', id: SAFARI_ID } as const] : []),
    ...(simulator === null
      ? []
      : [{ _tag: 'Simulator', id: simulatorId(simulator), name: simulator.name, udid: simulator.udid } as const]),
    ...(android === null
      ? []
      : [
          {
            _tag: 'Android',
            id: androidId(android),
            name: android.name,
            serial: android.serial,
            avd: android.avd,
          } as const,
        ]),
  ]
}

/** The project a folder belongs to: its own name, or the project of a worktree pier made in its folder. */
export function profileOf(folder: string, home: string): string {
  const worktree = folder.startsWith(`${home}/worktrees/`) ? folder.slice(home.length + 11).split('/')[0] : undefined
  return (
    worktree ??
    folder
      .split('/')
      .filter((part) => part !== '')
      .at(-1) ??
    'pier'
  )
}

export function isDevice(target: PreviewTarget): boolean {
  return target._tag === 'Simulator' || target._tag === 'Android'
}

/** A browser belongs to a thread (its own window or webview); a device is one for all threads. */
export function scopeKey(threadId: ThreadId, target: PreviewTarget): string {
  return isDevice(target) ? target.id : `${threadId}/${target.id}`
}

/** The Preview tab of `threadId`. */
export function viewOf(model: Model, threadId: ThreadId): PreviewState {
  const targets = targetsOf(model, threadId)
  const wanted = model.selected.get(threadId)
  return {
    targets: targets.map((target) => {
      const key = scopeKey(threadId, target)
      return {
        target,
        holder: model.holds.get(key)?.holder ?? null,
        state: model.states.get(key) ?? defaultState(model, target),
        setup: target._tag === 'Simulator' ? model.simulatorSetup : null,
      }
    }),
    selected: targets.find((target) => target.id === wanted)?.id ?? targets[0]?.id ?? null,
  }
}

function defaultState(model: Model, target: PreviewTarget): TargetState {
  return target._tag === 'Builtin' && model.bridges > 0 ? { _tag: 'On', page: null, app: null } : { _tag: 'Off' }
}

/** The target `wanted` names, by id or name, or the thread's own: the selected one of `kind`, else the first. */
export function resolveTarget(
  model: Model,
  threadId: ThreadId,
  kind: 'browser' | 'device',
  wanted: string | null,
): PreviewTarget | null {
  const targets = targetsOf(model, threadId).filter((target) => isDevice(target) === (kind === 'device'))
  if (wanted !== null) {
    const name = wanted.trim().toLowerCase()
    return (
      targets.find((target) => target.id.toLowerCase() === name || targetLabel(target).toLowerCase() === name) ??
      targets.find((target) => ALIASES[target._tag].includes(name)) ??
      null
    )
  }
  const selected = targets.find((target) => target.id === model.selected.get(threadId))
  if (selected !== undefined) return selected
  // The built-in browser needs a desktop window to run in.
  return targets.find((target) => target._tag !== 'Builtin' || model.bridges > 0) ?? null
}

const ALIASES: Record<PreviewTarget['_tag'], readonly string[]> = {
  Builtin: ['built-in', 'builtin', 'webview', 'in-app'],
  Chromium: ['chromium', 'chrome', 'edge', 'external', 'cdp'],
  Safari: ['safari', 'webkit'],
  Simulator: ['ios', 'iphone', 'simulator', 'ipad'],
  Android: ['android', 'emulator', 'pixel', 'adb'],
}

/** Whether pi in `threadId` may use a target now; it waits while the user or another thread's pi holds it. */
export function mayUse(holds: ReadonlyMap<string, Hold>, key: string, threadId: ThreadId): boolean {
  const hold = holds.get(key)
  return hold === undefined || (hold.holder === 'agent' && hold.threadId === threadId)
}

/** Releases what pi held in threads that stopped working. */
export function releaseFinished(
  holds: ReadonlyMap<string, Hold>,
  working: (threadId: ThreadId) => boolean,
): ReadonlyMap<string, Hold> {
  return new Map([...holds].filter(([, hold]) => hold.holder === 'user' || working(hold.threadId)))
}
