import type { BuiltinRequest, BuiltinResult, BuiltinTab, TabsOp, ThreadId } from '@pier/protocol'
import { Option, Predicate } from 'effect'
import { decodeJson, shellCdp } from '../../state/preview.ts'

// The built-in browser: Electron <webview> tabs, kept by thread for the app's whole life so a page survives switching
// threads or tabs. They live in one fixed layer over the window; the tab shown in the Preview tab is placed over its
// page area, the others wait behind the app at their last size, still rendering for pi.

type Tab = {
  readonly key: number
  readonly element: HTMLElement
  readonly ready: Promise<number>
  url: string
  title: string
  loading: boolean
}

type ThreadTabs = { readonly profile: string; tabs: Tab[]; active: number }

export type Rect = { readonly left: number; readonly top: number; readonly width: number; readonly height: number }

/** A rounded window cut in the shown webview, for a popover of the app's that opens over the page. */
export type Hole = Rect & { readonly radius: number }

export type TabView = { readonly key: number; readonly url: string; readonly title: string; readonly loading: boolean }

export type ThreadView = { readonly profile: string; readonly tabs: readonly TabView[]; readonly active: number }

const threads = new Map<ThreadId, ThreadTabs>()
const listeners = new Set<() => void>()
let placement: {
  readonly threadId: ThreadId
  readonly rect: Rect
  readonly blocked: boolean
  readonly holes: readonly Hole[]
} | null = null
let size = { width: 1024, height: 768 }
let nextKey = 0
let layer: HTMLElement | null = null
/** Bumped on every change, for `useSyncExternalStore`. */
let version = 0

export function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function snapshot(): number {
  return version
}

/** The thread's tabs, or null before the built-in browser opened one for it. */
export function viewOf(threadId: ThreadId): ThreadView | null {
  const thread = threads.get(threadId)
  if (thread === undefined) return null
  return {
    profile: thread.profile,
    active: thread.active,
    tabs: thread.tabs.map(({ key, url, title, loading }) => ({ key, url, title, loading })),
  }
}

/**
 * Shows the thread's current tab over `rect`, or none when `rect` is null; `blocked` keeps the user's input out and
 * `holes` lets the app's popovers show through.
 */
export function place(threadId: ThreadId, rect: Rect | null, blocked: boolean, holes: readonly Hole[]) {
  const next = rect === null ? null : { threadId, rect, blocked, holes }
  if (JSON.stringify(next) === JSON.stringify(placement)) return
  if (rect === null && placement?.threadId !== threadId) return
  placement = next
  if (rect !== null) size = { width: Math.round(rect.width), height: Math.round(rect.height) }
  layout()
}

/** The thread's tabs, opening its first one when it has none. */
export function open(threadId: ThreadId, profile: string): ThreadTabs {
  const existing = threads.get(threadId)
  if (existing !== undefined && existing.tabs.length > 0) return existing
  const thread: ThreadTabs = existing ?? { profile, tabs: [], active: 0 }
  thread.tabs = [createTab(thread, 'about:blank')]
  thread.active = 0
  threads.set(threadId, thread)
  changed()
  return thread
}

export function openTab(threadId: ThreadId, profile: string, url: string) {
  const thread = open(threadId, profile)
  thread.tabs = [...thread.tabs, createTab(thread, url)]
  thread.active = thread.tabs.length - 1
  changed()
}

export function selectTab(threadId: ThreadId, index: number) {
  const thread = threads.get(threadId)
  if (thread === undefined || thread.tabs[index] === undefined) return
  thread.active = index
  changed()
}

export function closeTab(threadId: ThreadId, index: number) {
  const thread = threads.get(threadId)
  const tab = thread?.tabs[index]
  if (thread === undefined || tab === undefined) return
  tab.element.remove()
  thread.tabs = thread.tabs.filter((_, at) => at !== index)
  thread.active = Math.min(thread.active, Math.max(0, thread.tabs.length - 1))
  changed()
}

/** Calls a method of the thread's current webview, such as `goBack` or `loadURL`. */
export function act(threadId: ThreadId, method: 'goBack' | 'goForward' | 'reload' | 'loadURL', ...args: string[]) {
  const thread = threads.get(threadId)
  const tab = thread?.tabs[thread.active]
  if (tab !== undefined) void tab.ready.then(() => call(tab.element, method, ...args))
}

/** Runs one of the host's commands in the thread's webviews. */
export async function runBuiltin({ threadId, profile, command }: BuiltinRequest): Promise<BuiltinResult> {
  const cdp = shellCdp()
  if (cdp === null) return { _tag: 'Failed', message: 'The built-in browser needs the pier desktop app.' }
  try {
    const thread = open(threadId, profile)
    if (command._tag === 'Tabs') {
      applyTabs(threadId, profile, command.op)
      await Promise.all(thread.tabs.map((tab) => tab.ready))
      return { _tag: 'Tabs', tabs: tabsOf(thread) }
    }
    const tab = thread.tabs[thread.active]
    if (tab === undefined) return { _tag: 'Failed', message: 'The built-in browser has no tab open.' }
    const value = await cdp(await tab.ready, command.method, command.params)
    return { _tag: 'Ok', value: Option.getOrElse(decodeJson(value ?? null), () => null) }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { _tag: 'Failed', message: message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }
  }
}

function applyTabs(threadId: ThreadId, profile: string, op: TabsOp) {
  if (op.open !== null) openTab(threadId, profile, op.open)
  if (op.select !== null) selectTab(threadId, op.select)
  if (op.close !== null) closeTab(threadId, op.close)
}

function tabsOf(thread: ThreadTabs): readonly BuiltinTab[] {
  return thread.tabs.map((tab, index) => ({ url: tab.url, title: tab.title, active: index === thread.active }))
}

function createTab(thread: ThreadTabs, url: string): Tab {
  const element = document.createElement('webview')
  element.className = 'pv-webview'
  element.setAttribute('partition', `persist:pier-preview-${thread.profile.replace(/[^\w.-]/g, '-')}`)
  element.setAttribute('src', url)
  const ready = new Promise<number>((resolve) => {
    element.addEventListener('dom-ready', () => {
      const id: unknown = call(element, 'getWebContentsId')
      if (typeof id === 'number') resolve(id)
    })
  })
  const tab: Tab = { key: nextKey++, element, ready, url, title: '', loading: true }
  const update = (patch: Partial<Pick<Tab, 'url' | 'title' | 'loading'>>) => {
    Object.assign(tab, patch)
    changed()
  }
  element.addEventListener('did-start-loading', () => update({ loading: true }))
  element.addEventListener('did-stop-loading', () => update({ loading: false }))
  element.addEventListener('page-title-updated', (event) => update({ title: String(Reflect.get(event, 'title')) }))
  element.addEventListener('did-navigate', (event) => update({ url: String(Reflect.get(event, 'url')) }))
  element.addEventListener('did-navigate-in-page', (event) => {
    if (Reflect.get(event, 'isMainFrame') === true) update({ url: String(Reflect.get(event, 'url')) })
  })
  layerElement().append(element)
  return tab
}

function layerElement(): HTMLElement {
  if (layer === null) {
    layer = document.createElement('div')
    layer.className = 'pv-pool'
    document.body.append(layer)
  }
  return layer
}

function changed() {
  version++
  layout()
  for (const listener of listeners) listener()
}

function layout() {
  for (const [threadId, thread] of threads) {
    thread.tabs.forEach((tab, index) => {
      const shown = placement !== null && placement.threadId === threadId && index === thread.active
      const rect = shown && placement !== null ? placement.rect : { left: 0, top: 0, ...size }
      const style = tab.element.style
      style.left = `${rect.left}px`
      style.top = `${rect.top}px`
      style.width = `${rect.width}px`
      style.height = `${rect.height}px`
      style.clipPath = shown && placement !== null ? clipOut(placement.rect, placement.holes) : ''
      tab.element.toggleAttribute('data-shown', shown)
      tab.element.toggleAttribute('data-blocked', shown && placement?.blocked === true)
    })
  }
}

/** A clip path of `rect` without the holes, in `rect`'s coordinates. */
function clipOut(rect: Rect, holes: readonly Hole[]): string {
  if (holes.length === 0) return ''
  const cuts = holes.map(({ left, top, width, height, radius: r }) => {
    const x = left - rect.left
    const y = top - rect.top
    const arc = `A${r} ${r} 0 0 1`
    return `M${x + r} ${y}H${x + width - r}${arc} ${x + width} ${y + r}V${y + height - r}${arc} ${x + width - r} ${y + height}H${x + r}${arc} ${x} ${y + height - r}V${y + r}${arc} ${x + r} ${y}Z`
  })
  return `path(evenodd, "M0 0H${rect.width}V${rect.height}H0Z${cuts.join('')}")`
}

function call(element: HTMLElement, method: string, ...args: unknown[]): unknown {
  const fn: unknown = Reflect.get(element, method)
  return Predicate.isFunction(fn) ? Reflect.apply(fn, element, args) : undefined
}
