// pi's preview tools: browser_* drive a web browser and device_* a simulator or phone, the ones the user watches in
// the thread's Preview tab. Each call goes to the host, which runs it and streams progress back.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AgentToolResult, ExtensionAPI, ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { AgentCall, BrowserAction, DeviceAction, Locator, ThreadId } from '@pier/protocol'
import { PreviewRpcs, ThreadId as ThreadIdSchema } from '@pier/protocol'
import { Cause, Effect, Exit, Layer, Option, Schema, Stream } from 'effect'
import { RpcClient, RpcSerialization } from 'effect/rpc'
import { Socket } from 'effect/socket'
import type { Static, TSchema } from 'typebox'
import { Type } from 'typebox'

type Details = { readonly target: string | null }
type Result = AgentToolResult<Details>

export function registerPreview(pi: ExtensionAPI) {
  const home = process.env.PIER_HOME ?? join(homedir(), '.pier')

  function tool<P extends TSchema>(
    definition: Pick<ToolDefinition<P, Details>, 'name' | 'label' | 'description' | 'parameters'> & {
      readonly readOnly?: boolean
      readonly call: (params: Static<P>) => AgentCall
    },
  ) {
    pi.registerTool<P, Details>({
      name: definition.name,
      label: definition.label,
      description: definition.description,
      parameters: definition.parameters,
      namespace: definition.name.startsWith('browser_') ? BROWSER_NAMESPACE : DEVICE_NAMESPACE,
      executionMode: 'sequential',
      ...(definition.readOnly === true ? { annotations: { readOnlyHint: true } } : {}),
      execute: async (_id, params, signal, onUpdate, ctx) =>
        run(home, ThreadIdSchema.make(ctx.sessionManager.getSessionId()), definition.call(params), signal, (text) =>
          onUpdate?.({ content: [{ type: 'text', text }], details: { target: null } }),
        ),
    })
  }

  const target = Type.Optional(
    Type.String({
      description:
        'The target by name, such as "In-app browser", "Chrome" or "Safari". Leave it out to use the one the Preview tab shows.',
    }),
  )
  const browser = (action: BrowserAction, wanted: string | undefined): AgentCall => ({
    _tag: 'Browser',
    target: wanted ?? null,
    action,
  })
  const locator = {
    ref: Type.Optional(Type.String({ description: 'An element ref from browser_read, such as "e12".' })),
    selector: Type.Optional(Type.String({ description: 'A CSS selector.' })),
    text: Type.Optional(Type.String({ description: 'Text the element shows or its label.' })),
    x: Type.Optional(Type.Number({ description: 'Viewport x in CSS pixels, with y.' })),
    y: Type.Optional(Type.Number({ description: 'Viewport y in CSS pixels, with x.' })),
  }

  tool({
    name: 'browser_navigate',
    label: 'Open page',
    description: 'Opens a URL in the browser and waits until the page has loaded. Localhost URLs work.',
    parameters: Type.Object({ url: Type.String(), target }),
    call: (params) => browser({ _tag: 'Navigate', url: params.url }, params.target),
  })
  tool({
    name: 'browser_history',
    label: 'Back, forward or reload',
    description: 'Goes back, forward, or reloads the page, and waits until it has loaded.',
    parameters: Type.Object({
      go: Type.Union([Type.Literal('back'), Type.Literal('forward'), Type.Literal('reload')]),
      target,
    }),
    call: (params) => browser({ _tag: 'History', go: params.go }, params.target),
  })
  tool({
    name: 'browser_read',
    label: 'Read page',
    description:
      'Reads the page as an outline: headings, text, and each interactive element with a ref like [e12] to click or type into.',
    parameters: Type.Object({ target }),
    readOnly: true,
    call: (params) => browser({ _tag: 'Read' }, params.target),
  })
  tool({
    name: 'browser_click',
    label: 'Click',
    description:
      'Clicks an element, named by ref, selector or text, or a point, then waits until the page settles and says how long that took.',
    parameters: Type.Object({ ...locator, target }),
    call: (params) => browser({ _tag: 'Click', at: required(toLocator(params)) }, params.target),
  })
  tool({
    name: 'browser_type',
    label: 'Type',
    description:
      'Types text into the element named by ref, selector or text, or into the focused one. clear empties it first; submit presses Enter after.',
    parameters: Type.Object({
      ...locator,
      value: Type.String({ description: 'The text to type.' }),
      clear: Type.Optional(Type.Boolean()),
      submit: Type.Optional(Type.Boolean()),
      target,
    }),
    call: (params) =>
      browser(
        {
          _tag: 'Type',
          at: toLocator(params),
          text: params.value,
          clear: params.clear ?? false,
          submit: params.submit ?? false,
        },
        params.target,
      ),
  })
  tool({
    name: 'browser_press',
    label: 'Press key',
    description: 'Presses a key such as Enter, Escape, Tab or ArrowDown, optionally with modifiers: "Meta+a".',
    parameters: Type.Object({ key: Type.String(), target }),
    call: (params) => browser({ _tag: 'Press', key: params.key }, params.target),
  })
  tool({
    name: 'browser_scroll',
    label: 'Scroll',
    description:
      'Scrolls the page, or the element named by ref, selector or text, by dy CSS pixels; negative scrolls up.',
    parameters: Type.Object({ ...locator, dy: Type.Number(), target }),
    call: (params) => browser({ _tag: 'Scroll', at: toLocator(params), dy: params.dy }, params.target),
  })
  tool({
    name: 'browser_screenshot',
    label: 'Screenshot',
    description: 'Takes a screenshot of the viewport; its pixels are CSS pixels, so points in it can be clicked.',
    parameters: Type.Object({ target }),
    readOnly: true,
    call: (params) => browser({ _tag: 'Screenshot' }, params.target),
  })
  tool({
    name: 'browser_evaluate',
    label: 'Run JavaScript',
    description: 'Evaluates a JavaScript expression in the page and returns its value as JSON; promises are awaited.',
    parameters: Type.Object({ expression: Type.String(), target }),
    call: (params) => browser({ _tag: 'Evaluate', expression: params.expression }, params.target),
  })
  tool({
    name: 'browser_tabs',
    label: 'Tabs',
    description: 'Lists the tabs; open opens a URL in a new tab, select and close take a tab index.',
    parameters: Type.Object({
      open: Type.Optional(Type.String()),
      select: Type.Optional(Type.Number()),
      close: Type.Optional(Type.Number()),
      target,
    }),
    call: (params) =>
      browser(
        { _tag: 'Tabs', op: { open: params.open ?? null, select: params.select ?? null, close: params.close ?? null } },
        params.target,
      ),
  })

  const device = Type.Optional(
    Type.String({
      description:
        'The simulator or device by name, "ios" or "android". Leave it out to use the one the Preview tab shows.',
    }),
  )
  const onDevice = (action: DeviceAction, wanted: string | undefined): AgentCall => ({
    _tag: 'Device',
    target: wanted ?? null,
    action,
  })

  tool({
    name: 'device_install',
    label: 'Install app',
    description: 'Installs an app on the simulator or device, booting it first: a .app for iOS, an .apk for Android.',
    parameters: Type.Object({
      path: Type.String({ description: 'Absolute path of the .app or .apk.' }),
      target: device,
    }),
    call: (params) => onDevice({ _tag: 'Install', path: params.path }, params.target),
  })
  tool({
    name: 'device_open',
    label: 'Open app',
    description: 'Launches an app by bundle id or package, opens a URL or deep link, or both.',
    parameters: Type.Object({ app: Type.Optional(Type.String()), url: Type.Optional(Type.String()), target: device }),
    call: (params) => onDevice({ _tag: 'Open', app: params.app ?? null, url: params.url ?? null }, params.target),
  })
  tool({
    name: 'device_tap',
    label: 'Tap',
    description:
      'Taps the element whose label contains text, or a point in points (iOS) or dp (Android) from device_read.',
    parameters: Type.Object({
      text: Type.Optional(Type.String()),
      x: Type.Optional(Type.Number()),
      y: Type.Optional(Type.Number()),
      target: device,
    }),
    call: (params) => onDevice({ _tag: 'Tap', at: required(toLocator(params)) }, params.target),
  })
  tool({
    name: 'device_type',
    label: 'Type',
    description: 'Types text into the focused field.',
    parameters: Type.Object({ text: Type.String(), target: device }),
    call: (params) => onDevice({ _tag: 'Type', text: params.text }, params.target),
  })
  tool({
    name: 'device_swipe',
    label: 'Swipe',
    description: 'Swipes from one point to another, in points (iOS) or dp (Android).',
    parameters: Type.Object({
      from_x: Type.Number(),
      from_y: Type.Number(),
      to_x: Type.Number(),
      to_y: Type.Number(),
      duration_ms: Type.Optional(Type.Number()),
      target: device,
    }),
    call: (params) =>
      onDevice(
        {
          _tag: 'Swipe',
          from: { x: params.from_x, y: params.from_y },
          to: { x: params.to_x, y: params.to_y },
          durationMs: params.duration_ms ?? 300,
        },
        params.target,
      ),
  })
  tool({
    name: 'device_press',
    label: 'Press button',
    description: 'Presses home, back (Android), lock, enter or delete (one character before the cursor).',
    parameters: Type.Object({
      button: Type.Union([
        Type.Literal('home'),
        Type.Literal('back'),
        Type.Literal('lock'),
        Type.Literal('enter'),
        Type.Literal('delete'),
      ]),
      target: device,
    }),
    call: (params) => onDevice({ _tag: 'Press', button: params.button }, params.target),
  })
  tool({
    name: 'device_read',
    label: 'Read screen',
    description: 'Lists the elements on screen with their labels and the point to tap each.',
    parameters: Type.Object({ target: device }),
    readOnly: true,
    call: (params) => onDevice({ _tag: 'Read' }, params.target),
  })
  tool({
    name: 'device_screenshot',
    label: 'Screenshot',
    description: 'Takes a screenshot; its pixels are the points (iOS) or dp (Android) taps take.',
    parameters: Type.Object({ target: device }),
    readOnly: true,
    call: (params) => onDevice({ _tag: 'Screenshot' }, params.target),
  })
}

const BROWSER_NAMESPACE = {
  name: 'browser',
  description: 'A web browser the user watches in the Preview tab: built in, or one on this Mac.',
}
const DEVICE_NAMESPACE = {
  name: 'device',
  description: 'An iOS simulator or Android device the user watches in the Preview tab.',
}

/** Runs one call on the host; failures come back as the tool's error, with nothing about how the host is reached. */
async function run(
  home: string,
  threadId: ThreadId,
  call: AgentCall,
  signal: AbortSignal | undefined,
  progress: (text: string) => void,
): Promise<Result> {
  const host = Option.getOrNull(decodeHost(readOrEmpty(join(home, 'host.json'))))
  if (host === null) throw new Error('The pier host is not running.')
  const program = Effect.gen(function* () {
    const client = yield* RpcClient.make(PreviewRpcs)
    let result: Result | null = null
    yield* client.RunAgentCall({ threadId, call }).pipe(
      Stream.runForEach((event) =>
        Effect.sync(() => {
          if (event._tag === 'Progress') return progress(event.text)
          result = {
            content: [
              { type: 'text', text: event.text },
              ...(event.image === null ? [] : [{ type: 'image' as const, ...event.image }]),
            ],
            details: { target: event.target },
          }
        }),
      ),
    )
    return result
  }).pipe(Effect.scoped, Effect.provide(protocol(host)))
  const exit = await Effect.runPromiseExit(program, signal === undefined ? {} : { signal })
  if (Exit.isSuccess(exit)) {
    if (exit.value === null) throw new Error('The pier host ended the call without a result.')
    return exit.value
  }
  const failure = Option.getOrNull(Cause.findErrorOption(exit.cause))
  if (failure !== null && failure._tag === 'PreviewError') throw new Error(failure.message)
  if (Cause.hasInterruptsOnly(exit.cause)) throw new Error('Stopped.')
  throw new Error('Could not reach the pier host.')
}

function protocol(host: { readonly url: string; readonly token: string }) {
  const base = host.url.replace(/\/+$/, '').replace(/^http(s?):\/\//, (_, secure: string) => `ws${secure}://`)
  return RpcClient.layerProtocolSocket().pipe(
    Layer.provide(Socket.layerWebSocket(`${base}/rpc?token=${encodeURIComponent(host.token)}`)),
    Layer.provide(Socket.layerWebSocketConstructorGlobal),
    Layer.provide(RpcSerialization.layerJson),
  )
}

/** A locator from the ref, selector, text or point parameters, whichever is given first. */
function toLocator(params: {
  readonly ref?: string
  readonly selector?: string
  readonly text?: string
  readonly x?: number
  readonly y?: number
}): Locator | null {
  if (params.ref !== undefined) return { _tag: 'Ref', ref: params.ref }
  if (params.selector !== undefined) return { _tag: 'Selector', selector: params.selector }
  if (params.text !== undefined) return { _tag: 'Text', text: params.text }
  if (params.x !== undefined && params.y !== undefined) return { _tag: 'Point', x: params.x, y: params.y }
  return null
}

function required(locator: Locator | null): Locator {
  if (locator === null) throw new Error('Name the element with ref, selector or text, or give x and y.')
  return locator
}

function readOrEmpty(file: string): string {
  try {
    return readFileSync(file, 'utf8')
  } catch {
    return ''
  }
}

const decodeHost = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ url: Schema.String, token: Schema.String })),
)
