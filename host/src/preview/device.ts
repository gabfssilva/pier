import type { DeviceAction, DeviceButton, Frame, Image, Locator, Point, UserInput } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, Option, Schema } from 'effect'
import type { ActionResult, Progress } from './browser.ts'
import type { Size } from './images.ts'
import { pngImage } from './images.ts'
import { describeLocator } from './page.ts'

/** One element on a device screen, in points (iOS) or density-independent pixels (Android). */
export type ScreenElement = {
  readonly kind: string
  readonly label: string
  readonly value: string
  readonly x: number
  readonly y: number
  readonly width: number
  readonly height: number
}

/** What a simulator or a device can do; pi's device actions and the user's input on the frame are built from it. */
export type DeviceDriver = {
  readonly name: string
  /** Boots the device if it is off. */
  readonly start: (progress: Progress) => Effect.Effect<void, PreviewError>
  /** Installs an app file and returns its bundle id or package, when it can tell. */
  readonly install: (path: string) => Effect.Effect<string | null, PreviewError>
  readonly launch: (app: string) => Effect.Effect<void, PreviewError>
  readonly openUrl: (url: string) => Effect.Effect<void, PreviewError>
  readonly tap: (x: number, y: number) => Effect.Effect<void, PreviewError>
  readonly typeText: (text: string) => Effect.Effect<void, PreviewError>
  readonly swipe: (from: Point, to: Point, durationMs: number) => Effect.Effect<void, PreviewError>
  readonly press: (button: DeviceButton) => Effect.Effect<void, PreviewError>
  readonly elements: Effect.Effect<readonly ScreenElement[], PreviewError>
  /** The screen as PNG at one pixel per point, and its size in points. */
  readonly screenshot: Effect.Effect<{ readonly png: Uint8Array; readonly size: Size }, PreviewError>
  /** The screen at full resolution, for the frame viewer. */
  readonly frame: Effect.Effect<Frame, PreviewError>
  readonly screen: Effect.Effect<Size, PreviewError>
}

/** Runs one of pi's device actions and says what happened, in words for the model. */
export const runDeviceAction = Effect.fn('runDeviceAction')(function* (
  driver: DeviceDriver,
  action: DeviceAction,
  progress: Progress,
) {
  const text = (value: string): ActionResult => ({ text: value, image: null })
  yield* driver.start(progress)
  switch (action._tag) {
    case 'Install': {
      const file =
        action.path
          .split('/')
          .filter((part) => part !== '')
          .at(-1) ?? action.path
      yield* progress(`Installing ${file}`)
      const app = yield* driver.install(action.path)
      return text(
        app === null ? `Installed ${file} on ${driver.name}.` : `Installed ${file} (${app}) on ${driver.name}.`,
      )
    }
    case 'Open': {
      if (action.app === null && action.url === null) {
        return yield* new PreviewError({ message: 'Name an app to launch, a URL to open, or both.' })
      }
      if (action.app !== null) {
        yield* progress(`Opening ${action.app}`)
        yield* driver.launch(action.app)
      }
      if (action.url !== null) {
        yield* progress(`Opening ${action.url}`)
        yield* driver.openUrl(action.url)
      }
      return text(`Opened ${[action.app, action.url].filter((part) => part !== null).join(' at ')} on ${driver.name}.`)
    }
    case 'Tap': {
      yield* progress(`Tapping ${describeLocator(action.at)}`)
      const point = yield* aim(driver, action.at)
      yield* driver.tap(point.x, point.y)
      return text(`Tapped ${point.name}.`)
    }
    case 'Type':
      yield* progress('Typing')
      yield* driver.typeText(action.text)
      return text(`Typed ${JSON.stringify(action.text)}.`)
    case 'Swipe':
      yield* driver.swipe(action.from, action.to, action.durationMs)
      return text(`Swiped from ${action.from.x}, ${action.from.y} to ${action.to.x}, ${action.to.y}.`)
    case 'Press':
      yield* driver.press(action.button)
      return text(`Pressed ${action.button}.`)
    case 'Read': {
      const elements = yield* driver.elements
      return text(outline(driver.name, yield* driver.screen, elements))
    }
    case 'Screenshot': {
      const shot = yield* driver.screenshot
      return {
        text: `Screenshot of ${driver.name}, ${shot.size.width}x${shot.size.height}. Its pixels are the points taps take.`,
        image: pngImage(shot.png) satisfies Image,
      }
    }
  }
})

/** Forwards the user's tap, drag, scroll or typing on the frame; fractions of the frame become points. */
export const forwardInput = Effect.fn('forwardInput')(function* (driver: DeviceDriver, input: UserInput) {
  const screen = yield* driver.screen
  const at = (point: { readonly x: number; readonly y: number }) => ({
    x: point.x * screen.width,
    y: point.y * screen.height,
  })
  switch (input._tag) {
    case 'Tap': {
      const point = at(input.at)
      return yield* driver.tap(point.x, point.y)
    }
    case 'Drag':
      return yield* driver.swipe(at(input.from), at(input.to), 300)
    case 'Scroll': {
      const from = at(input.at)
      // A wheel moves content up as it scrolls down, so the finger travels the other way.
      const to = { x: from.x - input.dx * screen.width, y: from.y - input.dy * screen.height }
      return yield* driver.swipe(from, to, 200)
    }
    case 'Key':
      if (input.key === 'Enter') return yield* driver.press('enter')
      if (input.key === 'Backspace') return yield* driver.press('delete')
      // Keys the devices take no text for, such as arrows or shortcuts, do nothing.
      if (input.key.length === 1) return yield* driver.typeText(input.key)
      return
    case 'Text':
      return yield* driver.typeText(input.text)
  }
})

/** The elements of a screen as lines for the model, each with the point at its center. */
export function outline(name: string, screen: Size, elements: readonly ScreenElement[]): string {
  const lines = elements
    .filter((element) => element.label !== '' || element.value !== '')
    .map((element) => {
      const center = `${Math.round(element.x + element.width / 2)},${Math.round(element.y + element.height / 2)}`
      const value = element.value === '' || element.value === element.label ? '' : ` value="${element.value}"`
      return `[${center}] ${element.kind} "${element.label}"${value}`
    })
  return [`${name}, ${screen.width}x${screen.height} points. Tap an element at the point before it.`, ...lines].join(
    '\n',
  )
}

/** The element whose label or value contains `text`, ignoring case; the smallest when several do. */
export function findByLabel(elements: readonly ScreenElement[], text: string): ScreenElement | null {
  const wanted = text.toLowerCase()
  const matches = elements.filter(
    (element) => element.label.toLowerCase().includes(wanted) || element.value.toLowerCase().includes(wanted),
  )
  return matches.toSorted((a, b) => a.width * a.height - b.width * b.height)[0] ?? null
}

/**
 * The elements of `axe describe-ui`, a tree in points, flattened in reading order. Elements with no area are left out:
 * they are off screen, such as the icons of another home screen page.
 */
export function parseAxe(json: string): readonly ScreenElement[] {
  function flatten(node: AxeNode): readonly ScreenElement[] {
    const { frame } = node
    const own =
      frame.width > 0 && frame.height > 0
        ? [
            {
              kind: node.type ?? node.role_description ?? 'element',
              label: (node.AXLabel ?? '').trim(),
              value: (node.AXValue ?? '').trim(),
              x: frame.x,
              y: frame.y,
              width: frame.width,
              height: frame.height,
            },
          ]
        : []
    return [...own, ...(node.children ?? []).flatMap(flatten)]
  }

  return Option.getOrElse(decodeAxe(json), () => []).flatMap(flatten)
}

/** The nodes of a `uiautomator dump`, whose bounds are pixels, divided by `scale` into density-independent pixels. */
export function parseUiautomator(xml: string, scale: number): readonly ScreenElement[] {
  return [...xml.matchAll(/<node\b([^>]*?)\/?>/g)].flatMap((match) => {
    const attributes = match[1] ?? ''
    const attribute = (name: string) =>
      unescapeXml(new RegExp(`\\b${name}="([^"]*)"`).exec(attributes)?.[1] ?? '').trim()
    const bounds = /\[(-?\d+),(-?\d+)\]\[(-?\d+),(-?\d+)\]/.exec(attribute('bounds'))
    if (bounds === null) return []
    const [left, top, right, bottom] = bounds.slice(1).map(Number)
    if (left === undefined || top === undefined || right === undefined || bottom === undefined) return []
    const label = attribute('text') || attribute('content-desc')
    const kind = attribute('class').split('.').at(-1) ?? 'View'
    return [
      {
        kind: kind === '' ? 'View' : kind,
        label,
        value: attribute('text') !== '' && attribute('content-desc') !== '' ? attribute('content-desc') : '',
        x: left / scale,
        y: top / scale,
        width: (right - left) / scale,
        height: (bottom - top) / scale,
      },
    ]
  })
}

const aim = Effect.fnUntraced(function* (driver: DeviceDriver, at: Locator) {
  switch (at._tag) {
    case 'Point':
      return { x: at.x, y: at.y, name: `${Math.round(at.x)}, ${Math.round(at.y)}` }
    case 'Text':
    case 'Ref':
    case 'Selector': {
      const wanted = at._tag === 'Text' ? at.text : at._tag === 'Ref' ? at.ref : at.selector
      const element = findByLabel(yield* driver.elements, wanted)
      if (element === null)
        return yield* new PreviewError({ message: `Nothing on ${driver.name} is labelled ${wanted}.` })
      return {
        x: element.x + element.width / 2,
        y: element.y + element.height / 2,
        name: `${element.kind} "${element.label || element.value}"`,
      }
    }
  }
})

function unescapeXml(text: string): string {
  return text
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', "'")
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&#10;', ' ')
    .replaceAll('&amp;', '&')
}

type AxeNode = {
  readonly AXLabel?: string | null | undefined
  readonly AXValue?: string | null | undefined
  readonly type?: string | null | undefined
  readonly role_description?: string | null | undefined
  readonly frame: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }
  readonly children?: readonly AxeNode[] | undefined
}

const AxeNode = Schema.Struct({
  AXLabel: Schema.optional(Schema.NullOr(Schema.String)),
  AXValue: Schema.optional(Schema.NullOr(Schema.String)),
  type: Schema.optional(Schema.NullOr(Schema.String)),
  role_description: Schema.optional(Schema.NullOr(Schema.String)),
  frame: Schema.Struct({ x: Schema.Number, y: Schema.Number, width: Schema.Number, height: Schema.Number }),
  children: Schema.optional(Schema.Array(Schema.suspend((): Schema.Codec<AxeNode> => AxeNode))),
})

const decodeAxe = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Array(AxeNode)))
