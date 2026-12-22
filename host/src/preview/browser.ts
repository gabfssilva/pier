import type { BrowserAction, BuiltinTab, Image, Locator, PageInfo, TabsOp } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Clock, Effect, Option, Schema } from 'effect'
import { evaluated } from './cdp.ts'
import { fromBase64 } from './images.ts'
import {
  decodePageState,
  decodePlaced,
  decodeScrolled,
  describeLocator,
  locatorArgs,
  nameOf,
  type PageState,
  pageCall,
  settled,
  shortUrl,
} from './page.ts'

/** What one browser target can do to its current page; every browser action is built from these. */
export type PageDriver = {
  /** Runs a JavaScript expression in the page and returns its JSON value. */
  readonly evaluate: (expression: string) => Effect.Effect<unknown, PreviewError>
  /** A trusted click at a point of the viewport, in CSS pixels. */
  readonly clickAt: (x: number, y: number) => Effect.Effect<void, PreviewError>
  readonly insertText: (text: string) => Effect.Effect<void, PreviewError>
  /** A key such as `Enter`, `Tab`, `ArrowDown` or `a`, optionally with modifiers: `Meta+a`. */
  readonly pressKey: (key: string) => Effect.Effect<void, PreviewError>
  /** The viewport as PNG, one pixel per CSS pixel. */
  readonly screenshot: Effect.Effect<Uint8Array, PreviewError>
  /** Starts loading `url`; the caller waits for the page. */
  readonly navigate: (url: string) => Effect.Effect<void, PreviewError>
  readonly history: (go: 'back' | 'forward' | 'reload') => Effect.Effect<void, PreviewError>
  readonly tabs: (op: TabsOp) => Effect.Effect<readonly BuiltinTab[], PreviewError>
}

export type Progress = (text: string) => Effect.Effect<void>

export type ActionResult = { readonly text: string; readonly image: Image | null }

/** Runs one of pi's browser actions on a page and says what happened, in words for the model. */
export const runBrowserAction = Effect.fn('runBrowserAction')(function* (
  driver: PageDriver,
  action: BrowserAction,
  progress: Progress,
  toImage: (png: Uint8Array) => Image,
) {
  const text = (value: string): ActionResult => ({ text: value, image: null })
  switch (action._tag) {
    case 'Navigate': {
      const url = normalizeUrl(action.url)
      yield* progress(`Opening ${shortUrl(url)}`)
      const started = yield* Clock.currentTimeMillis
      yield* driver.navigate(url)
      const page = yield* waitForLoad(driver)
      return text(`Opened ${page.url} ("${page.title}") in ${seconds((yield* Clock.currentTimeMillis) - started)}.`)
    }
    case 'History': {
      yield* progress(action.go === 'reload' ? 'Reloading' : action.go === 'back' ? 'Going back' : 'Going forward')
      yield* driver.history(action.go)
      const page = yield* waitForLoad(driver)
      return text(`Now on ${page.url} ("${page.title}").`)
    }
    case 'Read':
      return text(String(yield* driver.evaluate(pageCall('read', 8000))))
    case 'Click': {
      yield* progress(`Clicking ${describeLocator(action.at)}`)
      const target = yield* aim(driver, action.at)
      const before = yield* pageState(driver)
      const started = yield* Clock.currentTimeMillis
      yield* driver.clickAt(target.x, target.y)
      return text(`Clicked ${target.name}. ${yield* settleReport(driver, before, started)}`)
    }
    case 'Type': {
      yield* progress(`Typing into ${action.at === null ? 'the page' : describeLocator(action.at)}`)
      const name = action.at === null ? 'the focused element' : yield* focus(driver, action.at, action.clear)
      const before = yield* pageState(driver)
      const started = yield* Clock.currentTimeMillis
      yield* driver.insertText(action.text)
      if (action.submit) yield* driver.pressKey('Enter')
      return text(
        `Typed into ${name}${action.submit ? ' and pressed Enter' : ''}. ${yield* settleReport(driver, before, started)}`,
      )
    }
    case 'Press': {
      const before = yield* pageState(driver)
      const started = yield* Clock.currentTimeMillis
      yield* driver.pressKey(action.key)
      return text(`Pressed ${action.key}. ${yield* settleReport(driver, before, started)}`)
    }
    case 'Scroll': {
      const args = action.at === null || action.at._tag === 'Point' ? [null, null] : locatorArgs(action.at)
      const scrolled = Option.getOrNull(
        decodeScrolled(yield* driver.evaluate(pageCall('scroll', args[0], args[1], action.dy))),
      )
      if (scrolled === null) return yield* new PreviewError({ message: 'Nothing on the page scrolled.' })
      return text(`Scrolled to ${scrolled.top} of ${scrolled.height} (${scrolled.view} visible).`)
    }
    case 'Screenshot': {
      const png = yield* driver.screenshot
      const page = yield* pageState(driver)
      return {
        text: `Screenshot of ${page.url}. Its pixels are CSS pixels, the coordinates point locators take.`,
        image: toImage(png),
      }
    }
    case 'Evaluate': {
      const value = yield* driver.evaluate(action.expression)
      const json = JSON.stringify(value === undefined ? null : value, null, 2) ?? 'null'
      return text(json.length > 8000 ? `${json.slice(0, 8000)}\n… (truncated)` : json)
    }
    case 'Tabs': {
      const tabs = yield* driver.tabs(action.op)
      return text(
        tabs
          .map((tab, index) => `${index}${tab.active ? ' (current)' : ''}: ${tab.title || 'Untitled'} — ${tab.url}`)
          .join('\n'),
      )
    }
  }
})

/** The page's own state, as the agent script reports it. */
export const pageState = Effect.fn('pageState')(function* (driver: PageDriver) {
  const state = decodePageState(yield* driver.evaluate(pageCall('state')))
  if (Option.isNone(state)) return yield* new PreviewError({ message: 'The page did not report its state.' })
  return state.value
})

export function pageInfo(state: PageState): PageInfo {
  return { url: state.url, title: state.title, loading: !state.ready }
}

/** `localhost:5173` gets `http://`; anything with a scheme stays as it is. */
export function normalizeUrl(url: string): string {
  const trimmed = url.trim()
  // Checked before the scheme: `localhost:5173` reads like the scheme `localhost`.
  if (/^(localhost|127\.|\[::1\]|[^/:]+:\d+(?:[/?#]|$))/i.test(trimmed)) return `http://${trimmed}`
  return /^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`
}

export function seconds(ms: number): string {
  return ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`
}

const SETTLE_QUIET_MS = 500
const SETTLE_LIMIT_MS = 120_000
const LOAD_LIMIT_MS = 60_000

/** Waits for the page after an action and says how long it took and how many requests ran. */
const settleReport = Effect.fnUntraced(function* (driver: PageDriver, before: PageState, started: number) {
  const after = yield* waitFor(driver, (state) => settled(state, SETTLE_QUIET_MS), SETTLE_LIMIT_MS)
  const elapsed = (yield* Clock.currentTimeMillis) - started
  if (after === null) return `The page was still busy after ${seconds(elapsed)}.`
  const requests = after.url === before.url ? after.requests - before.requests : after.requests
  const moved = after.url === before.url ? '' : ` It is now on ${after.url}.`
  const ran = requests === 0 ? 'no request ran' : requests === 1 ? '1 request ran' : `${requests} requests ran`
  return `The page settled after ${seconds(Math.max(0, elapsed - SETTLE_QUIET_MS))}; ${ran}.${moved}`
})

const waitForLoad = Effect.fnUntraced(function* (driver: PageDriver) {
  const state = yield* waitFor(driver, (state) => state.ready, LOAD_LIMIT_MS)
  return state ?? (yield* pageState(driver))
})

/** Polls the page until `done` holds or `limitMs` passes; a page that is navigating counts as not done. */
const waitFor = Effect.fnUntraced(function* (driver: PageDriver, done: (state: PageState) => boolean, limitMs: number) {
  const start = yield* Clock.currentTimeMillis
  while ((yield* Clock.currentTimeMillis) - start < limitMs) {
    const state = yield* pageState(driver).pipe(Effect.option)
    if (Option.isSome(state) && done(state.value)) return state.value
    yield* Effect.sleep('100 millis')
  }
  return null
})

type Aimed = { readonly x: number; readonly y: number; readonly name: string }

const aim = Effect.fnUntraced(function* (driver: PageDriver, at: Locator) {
  if (at._tag === 'Point') return { x: at.x, y: at.y, name: `the point ${Math.round(at.x)}, ${Math.round(at.y)}` }
  const [kind, value] = locatorArgs(at)
  const placed = Option.getOrNull(decodePlaced(yield* driver.evaluate(pageCall('locate', kind, value))))
  if (placed === null)
    return yield* new PreviewError({ message: `Nothing on the page matches ${describeLocator(at)}.` })
  return { x: placed.x, y: placed.y, name: nameOf(placed) } satisfies Aimed
})

const focus = Effect.fnUntraced(function* (driver: PageDriver, at: Locator, clear: boolean) {
  if (at._tag === 'Point') {
    yield* driver.clickAt(at.x, at.y)
    if (clear) yield* driver.pressKey('Meta+a')
    return `the element at ${Math.round(at.x)}, ${Math.round(at.y)}`
  }
  const [kind, value] = locatorArgs(at)
  const placed = Option.getOrNull(decodePlaced(yield* driver.evaluate(pageCall('focus', kind, value, clear))))
  if (placed === null)
    return yield* new PreviewError({ message: `Nothing on the page matches ${describeLocator(at)}.` })
  return nameOf(placed)
})

/** The DevTools protocol commands a page driver needs, sent to one tab. */
export type CdpPage = (
  method: string,
  params?: Readonly<Record<string, unknown>>,
) => Effect.Effect<unknown, PreviewError>

/** A page driver over the DevTools protocol, for the built-in browser and Chromium browsers. */
export function cdpPageDriver(
  send: CdpPage,
  tabs: (op: TabsOp) => Effect.Effect<readonly BuiltinTab[], PreviewError>,
  scale: (png: Uint8Array, width: number) => Effect.Effect<Uint8Array, PreviewError>,
): PageDriver {
  const evaluate = (expression: string) =>
    send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }).pipe(Effect.flatMap(evaluated))
  return {
    evaluate,
    clickAt: (x, y) => cdpClick(send, x, y),
    insertText: (text) => send('Input.insertText', { text }).pipe(Effect.asVoid),
    pressKey: (key) =>
      Effect.gen(function* () {
        const event = keyEvent(key)
        yield* send('Input.dispatchKeyEvent', {
          type: event.text === null ? 'rawKeyDown' : 'keyDown',
          ...cdpKey(event),
        })
        yield* send('Input.dispatchKeyEvent', { type: 'keyUp', ...cdpKey({ ...event, text: null }) })
      }),
    screenshot: Effect.gen(function* () {
      const width = Number(yield* evaluate('innerWidth'))
      const shot = Option.getOrNull(
        decodeScreenshot(
          yield* send('Page.captureScreenshot', { format: 'png' }).pipe(
            Effect.timeoutOrElse({
              duration: '15 seconds',
              orElse: () =>
                Effect.fail(
                  new PreviewError({
                    message: 'The browser drew no frame for 15 s; its window does not draw while the display sleeps.',
                  }),
                ),
            }),
          ),
        ),
      )
      if (shot === null) return yield* new PreviewError({ message: 'The browser sent no screenshot.' })
      return yield* scale(fromBase64(shot.data), width)
    }),
    navigate: (url) =>
      Effect.gen(function* () {
        const result = Option.getOrNull(decodeNavigated(yield* send('Page.navigate', { url })))
        if (result?.errorText !== undefined && result.errorText !== '') {
          return yield* new PreviewError({ message: `Could not open ${url}: ${result.errorText}` })
        }
      }),
    history: (go) =>
      Effect.gen(function* () {
        if (go === 'reload') return yield* send('Page.reload', {}).pipe(Effect.asVoid)
        const history = Option.getOrNull(decodeHistory(yield* send('Page.getNavigationHistory', {})))
        const entry = history?.entries[history.currentIndex + (go === 'back' ? -1 : 1)]
        if (entry === undefined) return yield* new PreviewError({ message: `There is no page to go ${go} to.` })
        yield* send('Page.navigateToHistoryEntry', { entryId: entry.id })
      }),
    tabs,
  }
}

/** A trusted left click at a point of the viewport, in CSS pixels. */
export function cdpClick(send: CdpPage, x: number, y: number): Effect.Effect<void, PreviewError> {
  const mouse = (type: string) =>
    send('Input.dispatchMouseEvent', {
      type,
      x,
      y,
      button: 'left',
      buttons: type === 'mousePressed' ? 1 : 0,
      clickCount: 1,
    })
  // No mouseMoved first: Chrome answers it only with the next frame, and a window on a sleeping display draws none.
  return Effect.all([mouse('mousePressed'), mouse('mouseReleased')]).pipe(Effect.asVoid)
}

export type KeyEvent = {
  readonly key: string
  readonly code: string
  readonly keyCode: number
  readonly text: string | null
  /** Alt 1, Control 2, Meta 4, Shift 8, as the DevTools protocol counts them. */
  readonly modifiers: number
}

/** A key name such as `Enter`, `ArrowDown`, `a` or `Meta+a` as the key event a keyboard sends. */
export function keyEvent(name: string): KeyEvent {
  const parts = name.split('+')
  const base = parts.length > 1 && parts.at(-1) === '' ? '+' : (parts.at(-1) ?? name)
  const modifiers = parts
    .slice(0, base === '+' ? -2 : -1)
    .reduce((sum, part) => sum + (MODIFIERS[part.toLowerCase()] ?? 0), 0)
  const named = NAMED_KEYS[base.toLowerCase()]
  if (named !== undefined) return { ...named, modifiers }
  const upper = base.toUpperCase()
  const code = /^[A-Z]$/.test(upper) ? `Key${upper}` : /^[0-9]$/.test(base) ? `Digit${base}` : ''
  // A key pressed with Control, Alt or Meta is a shortcut and types nothing.
  const text = (modifiers & 7) === 0 ? base : null
  return { key: base, code, keyCode: upper.charCodeAt(0), text, modifiers }
}

function cdpKey(event: KeyEvent) {
  return {
    key: event.key,
    code: event.code,
    windowsVirtualKeyCode: event.keyCode,
    modifiers: event.modifiers,
    ...(event.text === null ? {} : { text: event.text, unmodifiedText: event.text }),
  }
}

const MODIFIERS: Readonly<Record<string, number>> = {
  alt: 1,
  option: 1,
  control: 2,
  ctrl: 2,
  meta: 4,
  cmd: 4,
  command: 4,
  shift: 8,
}

const NAMED_KEYS: Readonly<Record<string, Omit<KeyEvent, 'modifiers'>>> = {
  enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  return: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  tab: { key: 'Tab', code: 'Tab', keyCode: 9, text: null },
  escape: { key: 'Escape', code: 'Escape', keyCode: 27, text: null },
  esc: { key: 'Escape', code: 'Escape', keyCode: 27, text: null },
  backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8, text: null },
  delete: { key: 'Delete', code: 'Delete', keyCode: 46, text: null },
  space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  ' ': { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  arrowup: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38, text: null },
  arrowdown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40, text: null },
  arrowleft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37, text: null },
  arrowright: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39, text: null },
  home: { key: 'Home', code: 'Home', keyCode: 36, text: null },
  end: { key: 'End', code: 'End', keyCode: 35, text: null },
  pageup: { key: 'PageUp', code: 'PageUp', keyCode: 33, text: null },
  pagedown: { key: 'PageDown', code: 'PageDown', keyCode: 34, text: null },
}

const decodeScreenshot = Schema.decodeUnknownOption(Schema.Struct({ data: Schema.String }))
const decodeNavigated = Schema.decodeUnknownOption(Schema.Struct({ errorText: Schema.optional(Schema.String) }))
const decodeHistory = Schema.decodeUnknownOption(
  Schema.Struct({ currentIndex: Schema.Number, entries: Schema.Array(Schema.Struct({ id: Schema.Number })) }),
)
