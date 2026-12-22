import { homedir } from 'node:os'
import type { BuiltinTab, Frame, PageInfo, TabsOp, TargetState, ThreadId, UserInput } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, Exit, FileSystem, Option, Path, Schema, Scope, Stream, SubscriptionRef, SynchronizedRef } from 'effect'
import type { HttpClient } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { run } from '../command.ts'
import { cdpClick, cdpPageDriver, keyEvent, type PageDriver } from './browser.ts'
import { type Cdp, connectCdp } from './cdp.ts'
import { PAGE_AGENT } from './page.ts'
import { freePort, getJson, poll } from './ports.ts'

/** A Chromium-family browser installed on the Mac. */
export type ChromiumApp = {
  readonly id: string
  readonly name: string
  /** The `.app` bundle. */
  readonly app: string
  /**
   * Whether pier can give it a profile of its own (`--user-data-dir`). Arc ignores that flag, so it runs with the
   * user's profile and pier can only attach to an Arc it opened itself.
   */
  readonly isolated: boolean
}

/** The profile name pier's own browser profiles show. */
export const AGENT_PROFILE = 'pi-agent'

/**
 * The Chromium browser the Preview tab offers: the one `browser` in `preview.json` (in pier's folder) names, else the
 * first installed one pier can give a profile of its own. `browsers` there adds browsers by name and path.
 */
export const discoverChromium = Effect.fn('discoverChromium')(function* (home: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const roots = ['/Applications', path.join(homedir(), 'Applications')]
  const known = yield* Effect.forEach(KNOWN, (browser) =>
    Effect.gen(function* () {
      for (const root of roots) {
        const app = path.join(root, `${browser.bundle}.app`)
        if (yield* fs.exists(app).pipe(Effect.orElseSucceed(() => false))) {
          return [{ id: `chromium:${slug(browser.name)}`, name: browser.name, app, isolated: browser.isolated }]
        }
      }
      return []
    }),
  )
  const config = yield* fs.readFileString(path.join(home, 'preview.json')).pipe(
    Effect.map((text) => Option.getOrNull(decodeConfig(text))),
    Effect.orElseSucceed(() => null),
  )
  const added = (config?.browsers ?? []).map((browser) => ({
    id: `chromium:${slug(browser.name)}`,
    name: browser.name,
    app: browser.path,
    isolated: true,
  }))
  return chooseChromium([...known.flat(), ...added], config?.browser ?? null)
})

/** The browser named `wanted`, else the first that runs with a profile of its own; Arc would bring the user's. */
export function chooseChromium(apps: readonly ChromiumApp[], wanted: string | null): ChromiumApp | null {
  if (wanted !== null) return apps.find((app) => app.name.toLowerCase() === wanted.toLowerCase()) ?? null
  return apps.find((app) => app.isolated) ?? null
}

/** A thread's window in a browser: its tabs, the one shown, and the viewport the frame viewer gives it. */
type ThreadWindow = {
  readonly tabs: readonly Tab[]
  readonly active: number
  readonly viewport: Viewport | null
}

type Tab = {
  readonly targetId: string
  readonly sessionId: string
  readonly url: string
  readonly title: string
  readonly loading: boolean
}

type Instance = {
  readonly cdp: Cdp
  readonly windows: SubscriptionRef.SubscriptionRef<ReadonlyMap<ThreadId, ThreadWindow>>
}

/** Reports a thread's state of a browser to the Preview tab. */
export type Report = (app: ChromiumApp, threadId: ThreadId, state: TargetState) => Effect.Effect<void>

export type Chromium = Effect.Success<ReturnType<typeof makeChromium>>

/**
 * Opens Chromium browsers with remote debugging and gives each thread a window of its own in them. A browser pier
 * started with its own profile closes with the host; Arc is opened through Launch Services and left running.
 */
export const makeChromium = Effect.fn('makeChromium')(function* (home: string, report: Report) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | HttpClient.HttpClient>()
  const layerScope = yield* Effect.scope
  const instances = yield* SynchronizedRef.make<ReadonlyMap<string, Instance>>(new Map())

  const folder = (app: ChromiumApp) => path.join(home, 'browsers', slug(app.name))

  const debuggerUrl = (port: number) =>
    getJson(`http://127.0.0.1:${port}/json/version`).pipe(
      Effect.map(Option.flatMap((json) => decodeVersion(json))),
      Effect.map(Option.map((version) => version.webSocketDebuggerUrl)),
    )

  const launch = Effect.fnUntraced(function* (app: ChromiumApp) {
    const portFile = path.join(folder(app), 'port')
    const saved = yield* fs.readFileString(portFile).pipe(
      Effect.map(Number),
      Effect.orElseSucceed(() => 0),
    )
    if (saved > 0) {
      const url = yield* debuggerUrl(saved)
      if (Option.isSome(url)) return url.value
    }
    const port = yield* freePort
    if (app.isolated) {
      const profile = path.join(folder(app), AGENT_PROFILE)
      yield* fs.makeDirectory(profile, { recursive: true }).pipe(Effect.orDie)
      yield* spawner
        .spawn(
          ChildProcess.make(path.join(app.app, 'Contents', 'MacOS', path.basename(app.app, '.app')), [
            `--remote-debugging-port=${port}`,
            `--user-data-dir=${profile}`,
            '--no-first-run',
            '--no-default-browser-check',
            // The agent's profile keeps its cookies without the macOS keychain, which would otherwise ask the user
            // to allow access, and hold every request until they answer.
            '--use-mock-keychain',
            // The window often sits behind pier or on a locked screen; pages there still run and take input at full speed.
            '--disable-backgrounding-occluded-windows',
            '--disable-renderer-backgrounding',
            '--disable-background-timer-throttling',
            '--window-size=1280,860',
            'about:blank',
          ]),
        )
        .pipe(
          Effect.mapError((cause) => new PreviewError({ message: `Could not open ${app.name}: ${cause.message}` })),
          Scope.provide(layerScope),
        )
    } else {
      yield* run('open', ['-a', app.app, '--args', `--remote-debugging-port=${port}`]).pipe(
        Effect.mapError((cause) => new PreviewError({ message: `Could not open ${app.name}: ${cause.message}` })),
      )
    }
    const url = yield* poll(debuggerUrl(port), 20_000)
    if (Option.isNone(url)) {
      return yield* new PreviewError({
        message: app.isolated
          ? `${app.name} did not start its DevTools server.`
          : `${app.name} is already open without remote debugging. Quit ${app.name} and pier opens it again for pi.`,
      })
    }
    yield* fs.makeDirectory(folder(app), { recursive: true }).pipe(Effect.orDie)
    yield* fs.writeFileString(portFile, String(port)).pipe(Effect.ignore)
    return url.value
  })

  const instanceOf = (app: ChromiumApp) =>
    SynchronizedRef.modifyEffect(instances, (map) => {
      const existing = map.get(app.id)
      if (existing !== undefined) return Effect.succeed([existing, map] as const)
      return Effect.gen(function* () {
        const url = yield* launch(app)
        const scope = yield* Scope.fork(layerScope, 'sequential')
        const cdp = yield* connectCdp(url).pipe(Scope.provide(scope))
        const windows = yield* SubscriptionRef.make<ReadonlyMap<ThreadId, ThreadWindow>>(new Map())
        const instance: Instance = { cdp, windows }
        yield* cdp.send('Target.setDiscoverTargets', { discover: true })
        yield* watchEvents(app, instance).pipe(Effect.forkIn(scope))
        // A browser that quits takes its windows with it; the next use opens it again.
        yield* cdp.closed.pipe(
          Effect.andThen(
            SynchronizedRef.update(instances, (current) => new Map([...current].filter(([id]) => id !== app.id))),
          ),
          Effect.andThen(SubscriptionRef.get(windows)),
          Effect.flatMap((all) => Effect.forEach(all.keys(), (threadId) => report(app, threadId, { _tag: 'Off' }))),
          Effect.andThen(Scope.close(scope, Exit.void)),
          Effect.forkIn(layerScope),
        )
        return [instance, new Map([...map, [app.id, instance]])] as const
      }).pipe(Effect.provideContext(services))
    })

  const publish = Effect.fnUntraced(function* (app: ChromiumApp, instance: Instance, threadId: ThreadId) {
    const window = (yield* SubscriptionRef.get(instance.windows)).get(threadId)
    const tab = window?.tabs[window.active]
    yield* report(
      app,
      threadId,
      tab === undefined
        ? { _tag: 'Off' }
        : {
            _tag: 'On',
            page: { url: tab.url, title: tab.title, loading: tab.loading },
            app: null,
          },
    )
  })

  const updateTabs = Effect.fnUntraced(function* (
    app: ChromiumApp,
    instance: Instance,
    change: (tab: Tab) => Tab | null,
  ) {
    function changed(window: ThreadWindow): ThreadWindow {
      const tabs = window.tabs.flatMap((tab) => {
        const updated = change(tab)
        return updated === null ? [] : [updated]
      })
      const same = tabs.length === window.tabs.length && tabs.every((tab, index) => tab === window.tabs[index])
      return same ? window : { ...window, tabs, active: Math.min(window.active, Math.max(0, tabs.length - 1)) }
    }
    const [before, after] = yield* SubscriptionRef.modify(instance.windows, (map) => {
      const next = new Map([...map].map(([threadId, window]) => [threadId, changed(window)] as const))
      return [[map, next] as const, next]
    })
    const touched = [...after]
      .filter(([threadId, window]) => before.get(threadId) !== window)
      .map(([threadId]) => threadId)
    yield* Effect.forEach(touched, (threadId) => publish(app, instance, threadId))
  })

  const watchEvents = (app: ChromiumApp, instance: Instance) =>
    Effect.flatMap(instance.cdp.events, (events) =>
      events.pipe(
        Stream.runForEach((event) => {
          switch (event.method) {
            case 'Target.targetInfoChanged':
              return Option.match(decodeTargetInfo(event.params), {
                onNone: () => Effect.void,
                onSome: ({ targetInfo }) =>
                  updateTabs(app, instance, (tab) =>
                    tab.targetId === targetInfo.targetId
                      ? { ...tab, url: targetInfo.url, title: targetInfo.title }
                      : tab,
                  ),
              })
            case 'Target.targetDestroyed':
              return Option.match(decodeTargetId(event.params), {
                onNone: () => Effect.void,
                onSome: ({ targetId }) => updateTabs(app, instance, (tab) => (tab.targetId === targetId ? null : tab)),
              })
            case 'Page.frameStartedLoading':
            case 'Page.frameStoppedLoading': {
              const loading = event.method === 'Page.frameStartedLoading'
              return Option.match(decodeFrameId(event.params), {
                onNone: () => Effect.void,
                // The main frame of a page target has the target's id.
                onSome: ({ frameId }) =>
                  updateTabs(app, instance, (tab) => (tab.targetId === frameId ? { ...tab, loading } : tab)),
              })
            }
            default:
              return Effect.void
          }
        }),
      ),
    ).pipe(Effect.scoped)

  const openTab = Effect.fnUntraced(function* (instance: Instance, url: string, viewport: ThreadWindow['viewport']) {
    const created = Option.getOrNull(
      decodeTargetId(yield* instance.cdp.send('Target.createTarget', { url, newWindow: true })),
    )
    if (created === null) return yield* new PreviewError({ message: 'The browser did not open a window.' })
    const attached = Option.getOrNull(
      decodeSession(yield* instance.cdp.send('Target.attachToTarget', { targetId: created.targetId, flatten: true })),
    )
    if (attached === null) return yield* new PreviewError({ message: 'Could not attach to the new window.' })
    const sessionId = attached.sessionId
    yield* instance.cdp.send('Page.enable', {}, sessionId)
    yield* instance.cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: PAGE_AGENT }, sessionId)
    if (viewport !== null) yield* instance.cdp.send('Emulation.setDeviceMetricsOverride', metrics(viewport), sessionId)
    return { targetId: created.targetId, sessionId, url, title: '', loading: false } satisfies Tab
  })

  /** The thread's window, opened with one blank tab the first time. */
  const windowOf = Effect.fnUntraced(function* (app: ChromiumApp, threadId: ThreadId) {
    const instance = yield* instanceOf(app)
    const existing = (yield* SubscriptionRef.get(instance.windows)).get(threadId)
    if (existing !== undefined && existing.tabs.length > 0) return { instance, window: existing }
    const tab = yield* openTab(instance, 'about:blank', existing?.viewport ?? null)
    const window: ThreadWindow = { tabs: [tab], active: 0, viewport: existing?.viewport ?? null }
    yield* SubscriptionRef.update(instance.windows, (map) => new Map([...map, [threadId, window]]))
    yield* publish(app, instance, threadId)
    return { instance, window }
  })

  const activeTab = Effect.fnUntraced(function* (app: ChromiumApp, threadId: ThreadId) {
    const { instance, window } = yield* windowOf(app, threadId)
    const tab = window.tabs[window.active]
    if (tab === undefined) return yield* new PreviewError({ message: `${app.name} has no tab for this thread.` })
    return { instance, tab }
  })

  const tabs = Effect.fnUntraced(function* (app: ChromiumApp, threadId: ThreadId, op: TabsOp) {
    const { instance, window } = yield* windowOf(app, threadId)
    let next = window
    if (op.open !== null) {
      const tab = yield* openTab(instance, op.open, window.viewport)
      next = { ...next, tabs: [...next.tabs, tab], active: next.tabs.length }
    }
    if (op.select !== null) {
      const tab = next.tabs[op.select]
      if (tab === undefined) return yield* new PreviewError({ message: `There is no tab ${op.select}.` })
      yield* instance.cdp.send('Target.activateTarget', { targetId: tab.targetId })
      next = { ...next, active: op.select }
    }
    if (op.close !== null) {
      const tab = next.tabs[op.close]
      if (tab === undefined) return yield* new PreviewError({ message: `There is no tab ${op.close}.` })
      yield* instance.cdp.send('Target.closeTarget', { targetId: tab.targetId })
      const remaining = next.tabs.filter((_, index) => index !== op.close)
      next = { ...next, tabs: remaining, active: Math.min(next.active, Math.max(0, remaining.length - 1)) }
    }
    const final = next
    yield* SubscriptionRef.update(instance.windows, (map) => new Map([...map, [threadId, final]]))
    yield* publish(app, instance, threadId)
    return final.tabs.map(
      (tab, index): BuiltinTab => ({ url: tab.url, title: tab.title, active: index === final.active }),
    )
  })

  return {
    /** The page driver of the thread's current tab, opening the browser and the window when needed. */
    driver: Effect.fnUntraced(function* (
      app: ChromiumApp,
      threadId: ThreadId,
      scale: (png: Uint8Array, width: number) => Effect.Effect<Uint8Array, PreviewError>,
    ) {
      yield* windowOf(app, threadId)
      const send = (method: string, params?: Readonly<Record<string, unknown>>) =>
        activeTab(app, threadId).pipe(
          Effect.flatMap(({ instance, tab }) => instance.cdp.send(method, params, tab.sessionId)),
        )
      return cdpPageDriver(send, (op) => tabs(app, threadId, op), scale) satisfies PageDriver
    }),

    /** A screencast of the thread's current tab; it follows the tab when another one becomes current. */
    frames: (app: ChromiumApp, threadId: ThreadId): Stream.Stream<Frame, PreviewError> =>
      Stream.unwrap(
        Effect.map(windowOf(app, threadId), ({ instance }) =>
          SubscriptionRef.changes(instance.windows).pipe(
            Stream.map((map) => {
              const window = map.get(threadId)
              return window?.tabs[window.active]?.sessionId ?? null
            }),
            Stream.changes,
            Stream.switchMap((sessionId) => (sessionId === null ? Stream.empty : screencast(instance.cdp, sessionId))),
          ),
        ),
      ),

    resize: Effect.fnUntraced(function* (app: ChromiumApp, threadId: ThreadId, size: Viewport) {
      const { instance, window } = yield* windowOf(app, threadId)
      const viewport = { width: Math.round(size.width), height: Math.round(size.height), scale: size.scale }
      if (
        window.viewport?.width === viewport.width &&
        window.viewport.height === viewport.height &&
        window.viewport.scale === viewport.scale
      ) {
        return
      }
      yield* SubscriptionRef.update(instance.windows, (map) => {
        const current = map.get(threadId)
        return current === undefined ? map : new Map([...map, [threadId, { ...current, viewport }]])
      })
      yield* Effect.forEach(window.tabs, (tab) =>
        instance.cdp.send('Emulation.setDeviceMetricsOverride', metrics(viewport), tab.sessionId).pipe(Effect.ignore),
      )
    }),

    /** The user's input on the frame, in fractions of the viewport. */
    input: Effect.fnUntraced(function* (app: ChromiumApp, threadId: ThreadId, input: UserInput) {
      const { instance, tab } = yield* activeTab(app, threadId)
      const send = (method: string, params: Readonly<Record<string, unknown>> = {}) =>
        instance.cdp.send(method, params, tab.sessionId)
      const size = Option.getOrNull(
        decodeViewport(
          yield* send('Runtime.evaluate', {
            expression: '({ width: innerWidth, height: innerHeight })',
            returnByValue: true,
          }),
        ),
      )
      const width = size?.result.value.width ?? 1280
      const height = size?.result.value.height ?? 800
      switch (input._tag) {
        case 'Tap':
          return yield* cdpClick(send, input.at.x * width, input.at.y * height)
        case 'Drag':
          return yield* new PreviewError({ message: 'Dragging is not forwarded to browsers.' })
        case 'Scroll':
          return yield* send('Input.dispatchMouseEvent', {
            type: 'mouseWheel',
            x: input.at.x * width,
            y: input.at.y * height,
            deltaX: input.dx * width,
            deltaY: input.dy * height,
          }).pipe(Effect.asVoid)
        case 'Key': {
          const event = keyEvent(input.key)
          const key = {
            key: event.key,
            code: event.code,
            windowsVirtualKeyCode: event.keyCode,
            modifiers: event.modifiers,
          }
          yield* send(
            'Input.dispatchKeyEvent',
            event.text === null ? { type: 'rawKeyDown', ...key } : { type: 'keyDown', ...key, text: event.text },
          )
          return yield* send('Input.dispatchKeyEvent', { type: 'keyUp', ...key }).pipe(Effect.asVoid)
        }
        case 'Text':
          return yield* send('Input.insertText', { text: input.text }).pipe(Effect.asVoid)
      }
    }),

    /** The page the thread's window shows, if the browser is open. */
    page: Effect.fnUntraced(function* (app: ChromiumApp, threadId: ThreadId) {
      const instance = (yield* SynchronizedRef.get(instances)).get(app.id)
      if (instance === undefined) return null
      const window = (yield* SubscriptionRef.get(instance.windows)).get(threadId)
      const tab = window?.tabs[window.active]
      return tab === undefined ? null : ({ url: tab.url, title: tab.title, loading: tab.loading } satisfies PageInfo)
    }),
  }
})

function screencast(cdp: Cdp, sessionId: string): Stream.Stream<Frame, PreviewError> {
  return Stream.unwrap(
    Effect.gen(function* () {
      const events = yield* cdp.events
      yield* cdp.send(
        'Page.startScreencast',
        { format: 'jpeg', quality: 80, maxWidth: 2400, maxHeight: 2400 },
        sessionId,
      )
      yield* Effect.addFinalizer(() => cdp.send('Page.stopScreencast', {}, sessionId).pipe(Effect.ignore))
      return events.pipe(
        Stream.filter((event) => event.method === 'Page.screencastFrame' && event.sessionId === sessionId),
        Stream.map((event) => decodeScreencastFrame(event.params)),
        Stream.filter(Option.isSome),
        Stream.map((frame) => frame.value),
        Stream.mapEffect((frame) =>
          cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }, sessionId).pipe(
            Effect.ignore,
            Effect.as({
              data: frame.data,
              mimeType: 'image/jpeg',
              width: frame.metadata.deviceWidth,
              height: frame.metadata.deviceHeight,
            } satisfies Frame),
          ),
        ),
      )
    }),
  )
}

/** The frame viewer's size in CSS pixels and its device pixel ratio. */
type Viewport = { readonly width: number; readonly height: number; readonly scale: number }

function metrics(viewport: Viewport) {
  return { width: viewport.width, height: viewport.height, deviceScaleFactor: viewport.scale, mobile: false }
}

export function slug(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
}

const KNOWN = [
  { name: 'Chrome', bundle: 'Google Chrome', isolated: true },
  { name: 'Chrome Beta', bundle: 'Google Chrome Beta', isolated: true },
  { name: 'Chrome Canary', bundle: 'Google Chrome Canary', isolated: true },
  { name: 'Chromium', bundle: 'Chromium', isolated: true },
  { name: 'Edge', bundle: 'Microsoft Edge', isolated: true },
  { name: 'Brave', bundle: 'Brave Browser', isolated: true },
  { name: 'Vivaldi', bundle: 'Vivaldi', isolated: true },
  { name: 'Arc', bundle: 'Arc', isolated: false },
] as const

const PreviewConfig = Schema.Struct({
  browser: Schema.optional(Schema.String),
  browsers: Schema.optional(Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String }))),
})
const decodeConfig = Schema.decodeUnknownOption(Schema.fromJsonString(PreviewConfig))
const decodeVersion = Schema.decodeUnknownOption(Schema.Struct({ webSocketDebuggerUrl: Schema.String }))
const decodeTargetId = Schema.decodeUnknownOption(Schema.Struct({ targetId: Schema.String }))
const decodeSession = Schema.decodeUnknownOption(Schema.Struct({ sessionId: Schema.String }))
const decodeFrameId = Schema.decodeUnknownOption(Schema.Struct({ frameId: Schema.String }))
const decodeTargetInfo = Schema.decodeUnknownOption(
  Schema.Struct({ targetInfo: Schema.Struct({ targetId: Schema.String, url: Schema.String, title: Schema.String }) }),
)
const decodeScreencastFrame = Schema.decodeUnknownOption(
  Schema.Struct({
    data: Schema.String,
    sessionId: Schema.Number,
    metadata: Schema.Struct({ deviceWidth: Schema.Number, deviceHeight: Schema.Number }),
  }),
)
const decodeViewport = Schema.decodeUnknownOption(
  Schema.Struct({ result: Schema.Struct({ value: Schema.Struct({ width: Schema.Number, height: Schema.Number }) }) }),
)
