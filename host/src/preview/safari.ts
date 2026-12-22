import type { BuiltinTab, Frame, TabsOp, TargetState, ThreadId } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, Option, Schema, Scope, Semaphore, SynchronizedRef } from 'effect'
import { HttpClient, HttpClientRequest } from 'effect/http'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { PageDriver } from './browser.ts'
import { keyEvent } from './browser.ts'
import { fromBase64, imageSize } from './images.ts'
import { freePort, getJson, poll } from './ports.ts'

/** Reports a thread's state of Safari to the Preview tab. */
export type SafariReport = (threadId: ThreadId, state: TargetState) => Effect.Effect<void>

export type Safari = Effect.Success<ReturnType<typeof makeSafari>>

/**
 * Safari over WebDriver: one `safaridriver` for the host's life and one automation session, in which each thread gets
 * windows of its own. Commands go one at a time, since a command acts on the window WebDriver last switched to.
 */
export const makeSafari = Effect.fn('makeSafari')(function* (report: SafariReport) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const client = yield* HttpClient.HttpClient
  const layerScope = yield* Effect.scope
  const lock = yield* Semaphore.make(1)
  const driverPort = yield* SynchronizedRef.make<number | null>(null)
  const session = yield* SynchronizedRef.make<Session | null>(null)

  const startDriver = SynchronizedRef.modifyEffect(driverPort, (current) => {
    if (current !== null) return Effect.succeed([current, current] as const)
    return Effect.gen(function* () {
      const port = yield* freePort
      yield* spawner.spawn(ChildProcess.make('safaridriver', ['-p', String(port)])).pipe(
        Effect.mapError((cause) => new PreviewError({ message: `Could not start safaridriver: ${cause.message}` })),
        Scope.provide(layerScope),
      )
      const ready = yield* poll(
        getJson(`http://127.0.0.1:${port}/status`).pipe(Effect.provideService(HttpClient.HttpClient, client)),
        10_000,
      )
      if (Option.isNone(ready)) return yield* new PreviewError({ message: 'safaridriver did not start.' })
      return [port, port] as const
    })
  })

  /** One WebDriver command; `path` is relative to the session. */
  const command = Effect.fnUntraced(function* (
    port: number,
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body: unknown = {},
  ) {
    const url = `http://127.0.0.1:${port}${path}`
    const request =
      method === 'GET'
        ? HttpClientRequest.get(url)
        : method === 'DELETE'
          ? HttpClientRequest.delete(url)
          : HttpClientRequest.bodyJsonUnsafe(HttpClientRequest.post(url), body)
    const response = yield* client
      .execute(request)
      .pipe(Effect.mapError(() => new PreviewError({ message: 'safaridriver stopped answering.' })))
    const json = yield* response.json.pipe(
      Effect.mapError(() => new PreviewError({ message: 'safaridriver sent an answer pier cannot read.' })),
    )
    const decoded = Option.getOrNull(decodeReply(json))
    if (decoded === null) return yield* new PreviewError({ message: 'safaridriver sent an answer pier cannot read.' })
    const failure = Option.getOrNull(decodeFailure(decoded.value))
    if (response.status >= 400 || failure !== null) {
      return yield* new WebDriverFailure({ error: failure?.error ?? 'unknown error', message: failure?.message ?? '' })
    }
    return decoded.value
  })

  const sessionOf = SynchronizedRef.modifyEffect(session, (current) => {
    if (current !== null) return Effect.succeed([current, current] as const)
    return Effect.gen(function* () {
      const port = yield* startDriver
      const created = yield* command(port, 'POST', '/session', {
        capabilities: { alwaysMatch: { browserName: 'safari' } },
      }).pipe(
        Effect.catchTag('WebDriverFailure', (failure) => Effect.fail(new PreviewError({ message: failure.message }))),
      )
      const id = Option.getOrNull(decodeSession(created))
      if (id === null) return yield* new PreviewError({ message: 'safaridriver did not create a session.' })
      const handle = String(
        yield* command(port, 'GET', `/session/${id.sessionId}/window`).pipe(Effect.orElseSucceed(() => '')),
      )
      const fresh: Session = {
        port,
        id: id.sessionId,
        windows: new Map(),
        current: handle,
        spare: handle === '' ? null : handle,
      }
      yield* Effect.addFinalizer(() => command(port, 'DELETE', `/session/${id.sessionId}`).pipe(Effect.ignore)).pipe(
        Scope.provide(layerScope),
      )
      return [fresh, fresh] as const
    })
  })

  /** Runs `use` with the session switched to the thread's current window, one caller at a time. */
  const inWindow = <A>(
    threadId: ThreadId,
    use: (send: Send) => Effect.Effect<A, PreviewError | WebDriverFailure>,
  ): Effect.Effect<A, PreviewError> =>
    lock.withPermits(1)(
      Effect.gen(function* () {
        const current = yield* sessionOf
        const send: Send = (method, path, body) => command(current.port, method, `/session/${current.id}${path}`, body)
        const handle = yield* windowOf(current, threadId, send)
        if (handle !== current.current) {
          yield* send('POST', '/window', { handle })
          yield* SynchronizedRef.set(session, { ...current, current: handle })
        }
        return yield* use(send)
      }).pipe(
        Effect.catchTag('WebDriverFailure', (failure) =>
          Effect.gen(function* () {
            // The automation window was closed or Safari quit: the next command starts a new session.
            if (failure.error === 'invalid session id' || failure.error === 'no such window') {
              yield* SynchronizedRef.set(session, null)
            }
            return yield* new PreviewError({ message: failure.message || failure.error })
          }),
        ),
      ),
    )

  const windowOf = Effect.fnUntraced(function* (current: Session, threadId: ThreadId, send: Send) {
    const own = current.windows.get(threadId)
    const handle = own?.handles[own.active]
    if (handle !== undefined) return handle
    // The window the session opened with goes to the first thread; later threads get new windows.
    const opened =
      current.spare ?? Option.getOrNull(decodeHandle(yield* send('POST', '/window/new', { type: 'window' })))?.handle
    if (opened === undefined) return yield* new PreviewError({ message: 'Safari did not open a window.' })
    yield* SynchronizedRef.update(session, (latest) =>
      latest === null
        ? latest
        : {
            ...latest,
            spare: null,
            windows: new Map([...latest.windows, [threadId, { handles: [opened], active: 0 }]]),
          },
    )
    return opened
  })

  const publish = Effect.fnUntraced(function* (threadId: ThreadId, send: Send) {
    const url = String(yield* send('GET', '/url'))
    const title = String(yield* send('GET', '/title'))
    yield* report(threadId, { _tag: 'On', page: { url, title, loading: false }, app: null })
  })

  const driver = (
    threadId: ThreadId,
    scale: (png: Uint8Array, width: number) => Effect.Effect<Uint8Array, PreviewError>,
  ): PageDriver => {
    const run = <A>(use: (send: Send) => Effect.Effect<A, PreviewError | WebDriverFailure>) => inWindow(threadId, use)
    const evaluate = (expression: string) =>
      run((send) => send('POST', '/execute/sync', { script: `return ${expression}`, args: [] }))
    const keyActions = (actions: readonly { readonly type: 'keyDown' | 'keyUp'; readonly value: string }[]) =>
      run((send) => send('POST', '/actions', { actions: [{ type: 'key', id: 'keyboard', actions }] })).pipe(
        Effect.asVoid,
      )
    /** Holds `codes` down together, like a shortcut. */
    const keys = (codes: readonly string[]) =>
      keyActions([
        ...codes.map((value) => ({ type: 'keyDown' as const, value })),
        ...codes.toReversed().map((value) => ({ type: 'keyUp' as const, value })),
      ])
    return {
      evaluate,
      clickAt: (x, y) =>
        run((send) =>
          send('POST', '/actions', {
            actions: [
              {
                type: 'pointer',
                id: 'mouse',
                parameters: { pointerType: 'mouse' },
                actions: [
                  { type: 'pointerMove', duration: 0, origin: 'viewport', x: Math.round(x), y: Math.round(y) },
                  { type: 'pointerDown', button: 0 },
                  { type: 'pointerUp', button: 0 },
                ],
              },
            ],
          }),
        ).pipe(Effect.asVoid),
      insertText: (text) =>
        keyActions(
          [...text].flatMap((value) => [
            { type: 'keyDown' as const, value },
            { type: 'keyUp' as const, value },
          ]),
        ),
      pressKey: (key) => keys(webDriverKeys(key)),
      screenshot: Effect.gen(function* () {
        const width = Number(yield* evaluate('innerWidth'))
        const data = String(yield* run((send) => send('GET', '/screenshot')))
        return yield* scale(fromBase64(data), width)
      }),
      navigate: (url) =>
        Effect.gen(function* () {
          yield* report(threadId, {
            _tag: 'On',
            page: { url, title: '', loading: true },
            app: null,
          })
          yield* run((send) => send('POST', '/url', { url }).pipe(Effect.andThen(publish(threadId, send))))
        }),
      history: (go) =>
        run((send) =>
          send('POST', go === 'reload' ? '/refresh' : `/${go}`).pipe(Effect.andThen(publish(threadId, send))),
        ),
      tabs: (op) => tabs(threadId, op),
    }
  }

  const tabs = (threadId: ThreadId, op: TabsOp): Effect.Effect<readonly BuiltinTab[], PreviewError> =>
    inWindow(threadId, (send) =>
      Effect.gen(function* () {
        const current = yield* SynchronizedRef.get(session)
        const own = current?.windows.get(threadId)
        if (current === null || own === undefined) return []
        let next = own
        if (op.open !== null) {
          const handle = Option.getOrNull(decodeHandle(yield* send('POST', '/window/new', { type: 'tab' })))?.handle
          if (handle === undefined) return yield* new PreviewError({ message: 'Safari did not open a tab.' })
          yield* send('POST', '/window', { handle })
          yield* send('POST', '/url', { url: op.open })
          next = { handles: [...next.handles, handle], active: next.handles.length }
        }
        if (op.select !== null) {
          const handle = next.handles[op.select]
          if (handle === undefined) return yield* new PreviewError({ message: `There is no tab ${op.select}.` })
          yield* send('POST', '/window', { handle })
          next = { ...next, active: op.select }
        }
        if (op.close !== null) {
          const handle = next.handles[op.close]
          if (handle === undefined) return yield* new PreviewError({ message: `There is no tab ${op.close}.` })
          yield* send('POST', '/window', { handle })
          yield* send('DELETE', '/window')
          const handles = next.handles.filter((_, index) => index !== op.close)
          next = { handles, active: Math.min(next.active, Math.max(0, handles.length - 1)) }
          const shown = handles[next.active]
          if (shown !== undefined) yield* send('POST', '/window', { handle: shown })
        }
        const final = next
        yield* SynchronizedRef.update(session, (latest) =>
          latest === null
            ? latest
            : {
                ...latest,
                current: final.handles[final.active] ?? latest.current,
                windows: new Map([...latest.windows, [threadId, final]]),
              },
        )
        return yield* Effect.forEach(final.handles, (handle, index) =>
          Effect.gen(function* () {
            yield* send('POST', '/window', { handle })
            return {
              url: String(yield* send('GET', '/url')),
              title: String(yield* send('GET', '/title')),
              active: index === final.active,
            } satisfies BuiltinTab
          }),
        ).pipe(Effect.tap(() => send('POST', '/window', { handle: final.handles[final.active] ?? '' })))
      }),
    )

  return {
    driver,
    /** Opens the thread's automation window and reports its page. */
    start: (threadId: ThreadId) =>
      inWindow(threadId, (send) => publish(threadId, send)).pipe(
        Effect.tapError((error) => report(threadId, { _tag: 'Failed', message: error.message })),
      ),
    /** A screenshot of the thread's window, as the frame viewer shows it. */
    frame: (threadId: ThreadId): Effect.Effect<Frame, PreviewError> =>
      inWindow(threadId, (send) => send('GET', '/screenshot')).pipe(
        Effect.map((value) => {
          const data = String(value)
          const size = imageSize(fromBase64(data))
          return { data, mimeType: 'image/png', width: size?.width ?? 0, height: size?.height ?? 0 }
        }),
      ),
  }
})

/** The WebDriver key values for a key name such as `Enter` or `Meta+a`. */
export function webDriverKeys(name: string): readonly string[] {
  const event = keyEvent(name)
  const modifiers = [
    [8, ''],
    [2, ''],
    [1, ''],
    [4, ''],
  ] as const
  const held = modifiers.filter(([bit]) => (event.modifiers & bit) !== 0).map(([, code]) => code)
  return [...held, WEBDRIVER_KEYS[event.key] ?? event.key]
}

class WebDriverFailure extends Schema.TaggedError<WebDriverFailure>()('WebDriverFailure', {
  error: Schema.String,
  message: Schema.String,
}) {}

type Send = (
  method: 'GET' | 'POST' | 'DELETE',
  path: string,
  body?: unknown,
) => Effect.Effect<unknown, PreviewError | WebDriverFailure>

type Session = {
  readonly port: number
  readonly id: string
  readonly windows: ReadonlyMap<ThreadId, { readonly handles: readonly string[]; readonly active: number }>
  /** The window WebDriver acts on now. */
  readonly current: string
  /** The window the session opened with, until a thread takes it. */
  readonly spare: string | null
}

const WEBDRIVER_KEYS: Readonly<Record<string, string>> = {
  Enter: '',
  Tab: '',
  Escape: '',
  Backspace: '',
  Delete: '',
  ArrowLeft: '',
  ArrowUp: '',
  ArrowRight: '',
  ArrowDown: '',
  Home: '',
  End: '',
  PageUp: '',
  PageDown: '',
}

const decodeReply = Schema.decodeUnknownOption(Schema.Struct({ value: Schema.Unknown }))
const decodeFailure = Schema.decodeUnknownOption(Schema.Struct({ error: Schema.String, message: Schema.String }))
const decodeSession = Schema.decodeUnknownOption(Schema.Struct({ sessionId: Schema.String }))
const decodeHandle = Schema.decodeUnknownOption(Schema.Struct({ handle: Schema.String }))
