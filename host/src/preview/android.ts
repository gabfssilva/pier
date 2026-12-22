import type { DeviceButton, Frame, TargetState } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, Exit, FileSystem, Option, Path, Schedule, Scope, Stream, SynchronizedRef } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import type { Progress } from './browser.ts'
import type { DeviceDriver } from './device.ts'
import { parseUiautomator } from './device.ts'
import type { Size } from './images.ts'
import { imageSize, scaleTo, toBase64 } from './images.ts'
import { poll } from './ports.ts'
import { runBytes, runText } from './process.ts'
import { makeUsage } from './usage.ts'

/** A phone adb sees, or an emulator that is running or can boot. */
export type AndroidDevice = {
  /** adb's serial while it runs. */
  readonly serial: string | null
  /** The virtual device, for an emulator. */
  readonly avd: string | null
  readonly name: string
}

/** The SDK tools pier drives Android with. */
export type AndroidSdk = { readonly adb: string; readonly emulator: string | null }

/** Finds adb and the emulator in `$ANDROID_HOME`, `$ANDROID_SDK_ROOT`, Android Studio's default SDK, then on PATH. */
export const findAndroidSdk = Effect.fn('findAndroidSdk')(function* (
  env: Readonly<Record<string, string | undefined>>,
  home: string,
) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const roots = [env.ANDROID_HOME, env.ANDROID_SDK_ROOT, path.join(home, 'Library', 'Android', 'sdk')].flatMap(
    (root) => (root === undefined || root === '' ? [] : [root]),
  )
  const tool = Effect.fnUntraced(function* (folder: string, name: string) {
    for (const root of roots) {
      const candidate = path.join(root, folder, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    const found = yield* runText(name, 'which', [name]).pipe(Effect.option)
    return Option.match(found, { onNone: () => null, onSome: (text) => text.trim() || null })
  })
  const adb = yield* tool('platform-tools', 'adb')
  if (adb === null) return null
  return { adb, emulator: yield* tool('emulator', 'emulator') } satisfies AndroidSdk
})

export type AdbDevice = { readonly serial: string; readonly online: boolean; readonly model: string | null }

/** The lines of `adb devices -l`. */
export function parseAdbDevices(text: string): readonly AdbDevice[] {
  return text.split('\n').flatMap((line) => {
    const match = /^(\S+)\s+(device|offline|unauthorized|authorizing|recovery|sideload|bootloader)\b(.*)$/.exec(
      line.trim(),
    )
    if (match === null) return []
    const model = /\bmodel:(\S+)/.exec(match[3] ?? '')?.[1]
    return [{ serial: match[1] ?? '', online: match[2] === 'device', model: model?.replaceAll('_', ' ') ?? null }]
  })
}

/** The lines of `emulator -list-avds`, which may start with warnings. */
export function parseAvds(text: string): readonly string[] {
  return text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => /^[\w.-]+$/.test(line))
}

/** `Pixel_9_API_35` reads as `Pixel 9`. */
export function avdName(avd: string): string {
  return avd.replace(/_API_\d+$/i, '').replaceAll('_', ' ')
}

/** Joins phones, running emulators (with the AVD each runs) and AVDs that are off. */
export function androidDevices(
  adb: readonly AdbDevice[],
  running: ReadonlyMap<string, string>,
  avds: readonly string[],
): readonly AndroidDevice[] {
  const online = adb.filter((device) => device.online)
  const devices = online.map((device) => {
    const avd = running.get(device.serial) ?? null
    return { serial: device.serial, avd, name: avd === null ? (device.model ?? device.serial) : avdName(avd) }
  })
  const off = avds
    .filter((avd) => !devices.some((device) => device.avd === avd))
    .map((avd) => ({ serial: null, avd, name: avdName(avd) }))
  return [...devices, ...off]
}

/** The device the Preview tab offers: `current` while it exists, else a running one, else the first emulator. */
export function pickAndroid(devices: readonly AndroidDevice[], current: string | null): AndroidDevice | null {
  return (
    devices.find((device) => androidKey(device) === current) ??
    devices.find((device) => device.serial !== null) ??
    devices[0] ??
    null
  )
}

/** Stays the same while an emulator boots and gets a serial. */
export function androidKey(device: AndroidDevice): string {
  return device.avd === null ? `serial:${device.serial ?? ''}` : `avd:${device.avd}`
}

/** The port of the next emulator: even, from 5554, and not taken by a running one. */
export function emulatorPort(serials: readonly string[]): number {
  const taken = new Set(serials.map((serial) => Number(/^emulator-(\d+)$/.exec(serial)?.[1] ?? 0)))
  let port = 5554
  while (taken.has(port)) port += 2
  return port
}

/** The density `wm density` reports, the override winning; 160 is one pixel per dp. */
export function parseDensity(text: string): number | null {
  const override = /Override density:\s*(\d+)/.exec(text)?.[1]
  const physical = /Physical density:\s*(\d+)/.exec(text)?.[1]
  const density = Number(override ?? physical ?? Number.NaN)
  return Number.isFinite(density) && density > 0 ? density : null
}

/** Quotes `text` for the device's shell, which adb hands the command line to. */
export function shellQuote(text: string): string {
  return `'${text.replaceAll("'", `'\\''`)}'`
}

/** The argument of `input text`, which reads `%s` as a space. */
export function inputText(text: string): string {
  return shellQuote(text.replaceAll(' ', '%s'))
}

export function keyCode(button: DeviceButton): number {
  switch (button) {
    case 'home':
      return 3
    case 'back':
      return 4
    case 'lock':
      return 26
    case 'enter':
      return 66
    case 'delete':
      return 67
  }
}

/** The packages `pm list packages` prints. */
export function parsePackages(text: string): ReadonlySet<string> {
  return new Set(
    text
      .split('\n')
      .map((line) => /^package:(\S+)/.exec(line.trim())?.[1])
      .filter((name) => name !== undefined),
  )
}

export type AndroidReport = (device: AndroidDevice, state: TargetState) => Effect.Effect<void>

export type Androids = Effect.Success<ReturnType<typeof makeAndroids>>

const IDLE_SHUTDOWN_MS = 10 * 60 * 1000
const BOOT_LIMIT_MS = 3 * 60 * 1000

/**
 * Drives phones and emulators through adb. An emulator pier booted runs without a window, shows in the Preview tab,
 * and shuts down after ten minutes in which nothing used or watched it, and when the host stops.
 */
export const makeAndroids = Effect.fn('makeAndroids')(function* (sdk: AndroidSdk, report: AndroidReport) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>()
  const layerScope = yield* Effect.scope
  const states = yield* SynchronizedRef.make<ReadonlyMap<string, AndroidState>>(new Map())

  const stateOf = (key: string) => Effect.map(SynchronizedRef.get(states), (map) => map.get(key) ?? NEW_STATE)
  const change = (key: string, f: (state: AndroidState) => AndroidState) =>
    SynchronizedRef.update(states, (map) => new Map([...map, [key, f(map.get(key) ?? NEW_STATE)]]))

  const adb = (what: string, args: readonly string[]) => runText(what, sdk.adb, args)

  const list = Effect.gen(function* () {
    const adbDevices = parseAdbDevices(yield* adb('Could not list Android devices', ['devices', '-l']))
    const running = new Map<string, string>()
    for (const device of adbDevices.filter((candidate) => candidate.serial.startsWith('emulator-'))) {
      const avd = yield* adb('', ['-s', device.serial, 'emu', 'avd', 'name']).pipe(
        Effect.map((text) => text.split('\n')[0]?.trim() ?? ''),
        Effect.orElseSucceed(() => ''),
      )
      if (avd !== '') running.set(device.serial, avd)
    }
    const avds =
      sdk.emulator === null
        ? []
        : parseAvds(yield* runText('', sdk.emulator, ['-list-avds']).pipe(Effect.orElseSucceed(() => '')))
    return androidDevices(adbDevices, running, avds)
  })

  const usage = yield* makeUsage(IDLE_SHUTDOWN_MS, (key) =>
    Effect.gen(function* () {
      const state = yield* stateOf(key)
      if (state.serial !== null) yield* adb('', ['-s', state.serial, 'emu', 'kill']).pipe(Effect.ignore)
      if (state.process !== null) yield* Scope.close(state.process, Exit.void)
      yield* change(key, (current) => ({ ...current, serial: null, process: null, size: null }))
      if (state.device !== null) yield* report(state.device, { _tag: 'Off' })
    }).pipe(Effect.provideContext(services)),
  )

  const publish = Effect.fnUntraced(function* (device: AndroidDevice) {
    const key = androidKey(device)
    const state = yield* stateOf(key)
    yield* report(device, { _tag: 'On', page: null, app: state.app })
  })

  /** Starts the emulator without a window and waits until Android finished booting. */
  const boot = Effect.fnUntraced(function* (device: AndroidDevice, avd: string, progress: Progress) {
    const key = androidKey(device)
    if (sdk.emulator === null) {
      return yield* new PreviewError({ message: 'The Android emulator is not installed; add it with the SDK Manager.' })
    }
    yield* report(device, { _tag: 'Starting' })
    yield* progress(`Booting ${device.name}`)
    const serials = parseAdbDevices(yield* adb('Could not list Android devices', ['devices'])).map(
      (candidate) => candidate.serial,
    )
    const port = emulatorPort(serials)
    const serial = `emulator-${port}`
    const process = yield* Scope.fork(layerScope, 'sequential')
    yield* spawner
      .spawn(
        ChildProcess.make(sdk.emulator, [
          '-avd',
          avd,
          '-port',
          String(port),
          '-no-window',
          '-no-audio',
          '-no-boot-anim',
        ]),
      )
      .pipe(
        Effect.mapError((cause) => new PreviewError({ message: `Could not start ${device.name}: ${cause.message}` })),
        Scope.provide(process),
      )
    yield* change(key, (state) => ({ ...state, device, serial, process }))
    yield* usage.booted(key)
    const ready = yield* poll(
      adb('', ['-s', serial, 'shell', 'getprop', 'sys.boot_completed']).pipe(
        Effect.map((text) => (text.trim() === '1' ? Option.some(true) : Option.none())),
        Effect.orElseSucceed(() => Option.none<boolean>()),
      ),
      BOOT_LIMIT_MS,
    )
    if (Option.isNone(ready)) return yield* new PreviewError({ message: `${device.name} did not finish booting.` })
    return serial
  })

  const driver = (device: AndroidDevice): DeviceDriver => {
    const key = androidKey(device)
    const serial = Effect.gen(function* () {
      const known = (yield* stateOf(key)).serial ?? device.serial
      if (known === null) return yield* new PreviewError({ message: `${device.name} is not running.` })
      return known
    })
    const shell = (what: string, args: readonly string[]) =>
      Effect.flatMap(serial, (id) => adb(what, ['-s', id, 'shell', ...args]))
    const capture = Effect.flatMap(serial, (id) =>
      runBytes('Could not take a screenshot', sdk.adb, ['-s', id, 'exec-out', 'screencap', '-p']),
    )
    const scale = Effect.gen(function* () {
      const known = (yield* stateOf(key)).scale
      if (known !== null) return known
      const density = parseDensity(yield* shell('Could not read the screen density', ['wm', 'density']))
      const value = (density ?? 160) / 160
      yield* change(key, (state) => ({ ...state, scale: value }))
      return value
    })
    const screen = Effect.gen(function* () {
      const known = (yield* stateOf(key)).size
      if (known !== null) return known
      const ratio = yield* scale
      const size = imageSize(yield* capture)
      if (size === null) return yield* new PreviewError({ message: `${device.name} sent an unreadable screenshot.` })
      const dp: Size = { width: Math.round(size.width / ratio), height: Math.round(size.height / ratio) }
      yield* change(key, (state) => ({ ...state, size: dp }))
      return dp
    })
    const px = (value: number) => Effect.map(scale, (ratio) => String(Math.round(value * ratio)))
    const used = <A>(
      effect: Effect.Effect<A, PreviewError, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>,
    ) => usage.touch(key).pipe(Effect.andThen(effect), Effect.provideContext(services))
    const packages = shell('Could not list the apps', ['pm', 'list', 'packages']).pipe(Effect.map(parsePackages))

    return {
      name: device.name,
      start: (progress) =>
        used(
          Effect.gen(function* () {
            const state = yield* stateOf(key)
            const current = (yield* list).find((candidate) => androidKey(candidate) === key)
            if (current?.serial != null) {
              if (state.serial !== current.serial) {
                yield* change(key, (old) => ({ ...old, device: current, serial: current.serial }))
                yield* publish(current)
              }
              return
            }
            if (device.avd === null) return yield* new PreviewError({ message: `${device.name} is not connected.` })
            yield* boot(device, device.avd, progress).pipe(
              Effect.tapError((error) => report(device, { _tag: 'Failed', message: error.message })),
            )
            yield* publish(device)
          }),
        ),
      install: (path) =>
        used(
          Effect.gen(function* () {
            const before = yield* packages
            const id = yield* serial
            yield* adb(`Could not install ${path}`, ['-s', id, 'install', '-r', path])
            const added = [...(yield* packages)].filter((name) => !before.has(name))
            const file =
              path
                .split('/')
                .filter((part) => part !== '')
                .at(-1) ?? path
            yield* change(key, (state) => ({ ...state, app: file }))
            yield* publish(device)
            return added.length === 1 ? (added[0] ?? null) : null
          }),
        ),
      launch: (app) =>
        used(
          shell(`Could not launch ${app}`, [
            'monkey',
            '-p',
            shellQuote(app),
            '-c',
            'android.intent.category.LAUNCHER',
            '1',
          ]).pipe(Effect.asVoid),
        ),
      openUrl: (url) =>
        used(
          shell(`Could not open ${url}`, [
            'am',
            'start',
            '-a',
            'android.intent.action.VIEW',
            '-d',
            shellQuote(url),
          ]).pipe(Effect.asVoid),
        ),
      tap: (x, y) =>
        used(
          Effect.gen(function* () {
            yield* shell('Could not tap', ['input', 'tap', yield* px(x), yield* px(y)])
          }),
        ),
      typeText: (text) => used(shell('Could not type', ['input', 'text', inputText(text)]).pipe(Effect.asVoid)),
      swipe: (from, to, durationMs) =>
        used(
          Effect.gen(function* () {
            const points = yield* Effect.forEach([from.x, from.y, to.x, to.y], px)
            yield* shell('Could not swipe', ['input', 'swipe', ...points, String(Math.round(durationMs))])
          }),
        ),
      press: (button) =>
        used(shell(`Could not press ${button}`, ['input', 'keyevent', String(keyCode(button))]).pipe(Effect.asVoid)),
      elements: used(
        Effect.gen(function* () {
          const file = '/sdcard/pier-window.xml'
          yield* shell('Could not read the screen', ['uiautomator', 'dump', file])
          const xml = yield* shell('Could not read the screen', ['cat', file])
          return parseUiautomator(xml, yield* scale)
        }),
      ),
      screenshot: used(
        Effect.gen(function* () {
          const size = yield* screen
          return { png: yield* scaleTo(yield* capture, size.width), size }
        }),
      ),
      frame: used(
        Effect.gen(function* () {
          const png = yield* capture
          const size = imageSize(png)
          return {
            data: toBase64(png),
            mimeType: 'image/png',
            width: size?.width ?? 0,
            height: size?.height ?? 0,
          } satisfies Frame
        }),
      ),
      screen: used(screen),
    }
  }

  return {
    list: list.pipe(Effect.provideContext(services)),
    driver,
    /** Screenshots of the device as long as the stream runs; it counts as in use meanwhile. */
    frames: (device: AndroidDevice): Stream.Stream<Frame, PreviewError> => {
      const phone = driver(device)
      return Stream.unwrap(
        Effect.gen(function* () {
          yield* usage.watch(androidKey(device))
          yield* phone.start(() => Effect.void)
          return Stream.fromEffectSchedule(phone.frame, Schedule.spaced('150 millis'))
        }),
      )
    },
    publish: (device: AndroidDevice) =>
      (device.serial === null ? report(device, { _tag: 'Off' }) : publish(device)).pipe(
        Effect.provideContext(services),
      ),
  }
})

type AndroidState = {
  /** The device as last seen running. */
  readonly device: AndroidDevice | null
  readonly serial: string | null
  /** Holds the emulator pier started. */
  readonly process: Scope.Closeable | null
  /** The app file last installed. */
  readonly app: string | null
  /** Pixels per dp. */
  readonly scale: number | null
  /** The screen in dp. */
  readonly size: Size | null
}

const NEW_STATE: AndroidState = { device: null, serial: null, process: null, app: null, scale: null, size: null }
