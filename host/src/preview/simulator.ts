import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Frame, TargetState, ToolSetup } from '@pier/protocol'
import { PreviewError } from '@pier/protocol'
import { Effect, FileSystem, Option, Schedule, Schema, Stream, SynchronizedRef } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import { makeAxe } from './axe.ts'
import type { Progress } from './browser.ts'
import type { DeviceDriver } from './device.ts'
import { parseAxe } from './device.ts'
import type { Size } from './images.ts'
import { imageSize, scaleTo, toBase64 } from './images.ts'
import { runText } from './process.ts'
import { makeUsage } from './usage.ts'

export type SimDevice = {
  readonly udid: string
  readonly name: string
  /** Such as `iOS 27.2`. */
  readonly runtime: string
  readonly booted: boolean
  readonly deviceType: string
}

/** The iOS simulators Xcode has, newest runtime first. */
export const listSimulators = Effect.gen(function* () {
  const json = yield* runText('Could not list the simulators', 'xcrun', [
    'simctl',
    'list',
    'devices',
    'available',
    '-j',
  ])
  return parseSimulators(json)
})

export function parseSimulators(json: string): readonly SimDevice[] {
  const listing = Option.getOrNull(decodeListing(json))
  if (listing === null) return []
  return Object.entries(listing.devices)
    .filter(([runtime]) => runtime.includes('.iOS-'))
    .map(([runtime, devices]) => ({ runtime: runtimeName(runtime), devices }))
    .toSorted((a, b) => compareVersions(b.runtime, a.runtime))
    .flatMap(({ runtime, devices }) =>
      devices.map((device) => ({
        udid: device.udid,
        name: device.name,
        runtime,
        booted: device.state === 'Booted',
        deviceType: device.deviceTypeIdentifier,
      })),
    )
}

/**
 * The simulator the Preview tab offers: `current` while it exists, else a booted iPhone, else the newest "iPhone N Pro",
 * else any iPhone.
 */
export function pickSimulator(devices: readonly SimDevice[], current: string | null): SimDevice | null {
  const iPhones = devices.filter((device) => device.name.startsWith('iPhone'))
  const pro = iPhones
    .filter((device) => /^iPhone \d+ Pro$/.test(device.name))
    .toSorted((a, b) => compareVersions(b.runtime, a.runtime) || modelNumber(b.name) - modelNumber(a.name))
  return (
    devices.find((device) => device.udid === current) ??
    iPhones.find((device) => device.booted) ??
    pro[0] ??
    iPhones[0] ??
    devices[0] ??
    null
  )
}

export type SimReport = (device: SimDevice, state: TargetState) => Effect.Effect<void>

export type Simulators = Effect.Success<ReturnType<typeof makeSimulators>>

const IDLE_SHUTDOWN_MS = 10 * 60 * 1000

/**
 * Drives simulators with simctl (boot, install, launch, screenshots) and AXe (taps, typing, buttons, the accessibility
 * tree). A simulator pier booted shuts down after ten minutes in which nothing used or watched it, and when the host
 * stops. AXe is looked up in `axeFolders`, and `reportSetup` hears whether it is missing.
 */
export const makeSimulators = Effect.fn('makeSimulators')(function* (
  report: SimReport,
  axeFolders: readonly string[],
  reportSetup: (setup: ToolSetup | null) => Effect.Effect<void>,
) {
  const fs = yield* FileSystem.FileSystem
  const services = yield* Effect.context<ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>()
  const states = yield* SynchronizedRef.make<ReadonlyMap<string, SimState>>(new Map())
  const known = yield* SynchronizedRef.make<ReadonlyMap<string, SimDevice>>(new Map())
  const axe = yield* makeAxe(axeFolders, reportSetup)

  const stateOf = (udid: string) => Effect.map(SynchronizedRef.get(states), (map) => map.get(udid) ?? NEW_STATE)
  const change = (udid: string, f: (state: SimState) => SimState) =>
    SynchronizedRef.update(states, (map) => new Map([...map, [udid, f(map.get(udid) ?? NEW_STATE)]]))

  const usage = yield* makeUsage(IDLE_SHUTDOWN_MS, (udid) =>
    runText('Could not shut the simulator down', 'xcrun', ['simctl', 'shutdown', udid]).pipe(
      Effect.ignore,
      Effect.andThen(SynchronizedRef.get(known)),
      Effect.flatMap((devices) => {
        const device = devices.get(udid)
        return device === undefined ? Effect.void : report(device, { _tag: 'Off' })
      }),
      Effect.provideContext(services),
    ),
  )

  const publish = Effect.fnUntraced(function* (device: SimDevice) {
    const state = yield* stateOf(device.udid)
    yield* report(device, { _tag: 'On', page: null, app: state.app })
  })

  const shot = Effect.fnUntraced(function* (udid: string, type: 'png' | 'jpeg') {
    const file = join(tmpdir(), `pier-sim-${randomUUID()}.${type}`)
    return yield* Effect.gen(function* () {
      yield* runText('Could not take a screenshot of the simulator', 'xcrun', [
        'simctl',
        'io',
        udid,
        'screenshot',
        `--type=${type}`,
        '--display=1',
        file,
      ])
      return yield* fs
        .readFile(file)
        .pipe(Effect.mapError(() => new PreviewError({ message: 'The simulator wrote no screenshot.' })))
    }).pipe(Effect.ensuring(fs.remove(file).pipe(Effect.ignore)))
  })

  /** The main screen's scale, from the device type's capabilities (3 on recent iPhones, 2 on iPads). */
  const scaleOf = Effect.fnUntraced(function* (device: SimDevice) {
    const known = (yield* stateOf(device.udid)).scale
    if (known !== null) return known
    const types = Option.getOrNull(
      decodeTypes(yield* runText('Could not read the device types', 'xcrun', ['simctl', 'list', 'devicetypes', '-j'])),
    )
    const bundle = types?.devicetypes.find((type) => type.identifier === device.deviceType)?.bundlePath
    const capabilities =
      bundle === undefined
        ? null
        : Option.getOrNull(
            decodeCapabilities(
              yield* runText('Could not read the device type', 'plutil', [
                '-convert',
                'json',
                '-o',
                '-',
                join(bundle, 'Contents', 'Resources', 'capabilities.plist'),
              ]).pipe(Effect.orElseSucceed(() => '')),
            ),
          )
    const scale = capabilities?.capabilities.displays[0]?.scale ?? (device.name.startsWith('iPad') ? 2 : 3)
    yield* change(device.udid, (state) => ({ ...state, scale }))
    return scale
  })

  /** Runs AXe's `command` on the device; a failure keeps the first line of what AXe said. */
  const runAxe = Effect.fnUntraced(function* (
    what: string,
    device: SimDevice,
    command: string,
    args: readonly string[],
  ) {
    const path = yield* axe.path
    return yield* runText(what, path, [command, '--udid', device.udid, ...args]).pipe(
      Effect.mapError((error) => new PreviewError({ message: firstLine(error.message).replace(': Error: ', ': ') })),
    )
  })

  const driver = (device: SimDevice): DeviceDriver => {
    const screen = Effect.gen(function* () {
      const cached = (yield* stateOf(device.udid)).size
      if (cached !== null) return cached
      const scale = yield* scaleOf(device)
      const size = imageSize(yield* shot(device.udid, 'png'))
      if (size === null) return yield* new PreviewError({ message: 'The simulator wrote an unreadable screenshot.' })
      const points: Size = { width: Math.round(size.width / scale), height: Math.round(size.height / scale) }
      yield* change(device.udid, (state) => ({ ...state, size: points }))
      return points
    })
    const used = <A>(
      effect: Effect.Effect<A, PreviewError, ChildProcessSpawner.ChildProcessSpawner | FileSystem.FileSystem>,
    ) => usage.touch(device.udid).pipe(Effect.andThen(effect), Effect.provideContext(services))
    return {
      name: device.name,
      start: (progress: Progress) =>
        used(
          Effect.gen(function* () {
            yield* SynchronizedRef.update(known, (map) => new Map([...map, [device.udid, device]]))
            const devices = yield* listSimulators
            if (devices.find((candidate) => candidate.udid === device.udid)?.booted === true) return
            yield* report(device, { _tag: 'Starting' })
            yield* progress(`Booting ${device.name}`)
            yield* runText(`Could not boot ${device.name}`, 'xcrun', ['simctl', 'bootstatus', device.udid, '-b']).pipe(
              Effect.tapError((error) => report(device, { _tag: 'Failed', message: error.message })),
            )
            yield* usage.booted(device.udid)
            yield* publish(device)
          }),
        ),
      install: (path) =>
        used(
          Effect.gen(function* () {
            yield* runText(`Could not install ${path}`, 'xcrun', ['simctl', 'install', device.udid, path])
            const bundle = yield* runText('Could not read the app', 'plutil', [
              '-extract',
              'CFBundleIdentifier',
              'raw',
              join(path, 'Info.plist'),
            ]).pipe(
              Effect.map((text) => text.trim()),
              Effect.orElseSucceed(() => null),
            )
            const file =
              path
                .split('/')
                .filter((part) => part !== '')
                .at(-1) ?? path
            yield* change(device.udid, (state) => ({ ...state, app: file }))
            yield* publish(device)
            return bundle
          }),
        ),
      launch: (app) =>
        used(runText(`Could not launch ${app}`, 'xcrun', ['simctl', 'launch', device.udid, app]).pipe(Effect.asVoid)),
      openUrl: (url) =>
        used(runText(`Could not open ${url}`, 'xcrun', ['simctl', 'openurl', device.udid, url]).pipe(Effect.asVoid)),
      tap: (x, y) =>
        used(runAxe('Could not tap', device, 'tap', ['-x', String(x), '-y', String(y)]).pipe(Effect.asVoid)),
      // After `--`, text that starts with a dash is still text.
      typeText: (text) => used(runAxe('Could not type', device, 'type', ['--', text]).pipe(Effect.asVoid)),
      swipe: (from, to, durationMs) =>
        used(
          runAxe('Could not swipe', device, 'swipe', [
            '--start-x',
            String(from.x),
            '--start-y',
            String(from.y),
            '--end-x',
            String(to.x),
            '--end-y',
            String(to.y),
            '--duration',
            String(durationMs / 1000),
          ]).pipe(Effect.asVoid),
        ),
      press: (button) => {
        switch (button) {
          case 'home':
            return used(runAxe('Could not press Home', device, 'button', ['home']).pipe(Effect.asVoid))
          case 'lock':
            return used(runAxe('Could not press Lock', device, 'button', ['lock']).pipe(Effect.asVoid))
          case 'enter':
            // HID usage 40 is Return.
            return used(runAxe('Could not press Return', device, 'key', ['40']).pipe(Effect.asVoid))
          case 'delete':
            // HID usage 42 is Backspace.
            return used(runAxe('Could not press Delete', device, 'key', ['42']).pipe(Effect.asVoid))
          case 'back':
            return Effect.fail(
              new PreviewError({ message: 'iOS has no back button; tap the back control of the app instead.' }),
            )
        }
      },
      elements: used(
        Effect.map(runAxe('Could not read the screen', device, 'describe-ui', ['--minimal-keys']), parseAxe),
      ),
      screenshot: used(
        Effect.gen(function* () {
          const size = yield* screen
          const png = yield* scaleTo(yield* shot(device.udid, 'png'), size.width)
          return { png, size }
        }),
      ),
      frame: used(
        Effect.gen(function* () {
          const jpeg = yield* shot(device.udid, 'jpeg')
          const size = imageSize(jpeg)
          return {
            data: toBase64(jpeg),
            mimeType: 'image/jpeg',
            width: size?.width ?? 0,
            height: size?.height ?? 0,
          } satisfies Frame
        }),
      ),
      screen: used(screen),
    }
  }

  return {
    driver,
    /** Installs AXe, which taps, types and reads simulators. */
    install: axe.install,
    /** Screenshots of the simulator as long as the stream runs; it counts as in use meanwhile. */
    frames: (device: SimDevice): Stream.Stream<Frame, PreviewError> => {
      const sim = driver(device)
      return Stream.unwrap(
        Effect.gen(function* () {
          yield* usage.watch(device.udid)
          yield* sim.start(() => Effect.void)
          return Stream.fromEffectSchedule(sim.frame, Schedule.spaced('120 millis'))
        }),
      )
    },
    /** Reports whether the simulator runs and whether AXe is missing. */
    publish: (device: SimDevice) =>
      Effect.flatMap(listSimulators, (devices) =>
        devices.find((candidate) => candidate.udid === device.udid)?.booted === true
          ? publish(device)
          : report(device, { _tag: 'Off' }),
      ).pipe(Effect.andThen(axe.check), Effect.provideContext(services), Effect.ignore),
  }
})

type SimState = {
  /** The app file last installed. */
  readonly app: string | null
  readonly scale: number | null
  /** The screen in points. */
  readonly size: Size | null
}

const NEW_STATE: SimState = { app: null, scale: null, size: null }

function firstLine(text: string): string {
  return text.split('\n')[0] ?? text
}

function runtimeName(id: string): string {
  const match = /SimRuntime\.([A-Za-z]+)-(\d+(?:-\d+)*)$/.exec(id)
  return match === null ? id : `${match[1]} ${(match[2] ?? '').replaceAll('-', '.')}`
}

function compareVersions(a: string, b: string): number {
  const numbers = (text: string) => (text.match(/\d+/g) ?? []).map(Number)
  const [left, right] = [numbers(a), numbers(b)]
  const length = Math.max(left.length, right.length)
  for (let index = 0; index < length; index++) {
    const difference = (left[index] ?? 0) - (right[index] ?? 0)
    if (difference !== 0) return difference
  }
  return 0
}

function modelNumber(name: string): number {
  return Number(/\d+/.exec(name)?.[0] ?? 0)
}

const decodeListing = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      devices: Schema.Record(
        Schema.String,
        Schema.Array(
          Schema.Struct({
            udid: Schema.String,
            name: Schema.String,
            state: Schema.String,
            deviceTypeIdentifier: Schema.String,
          }),
        ),
      ),
    }),
  ),
)

const decodeTypes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      devicetypes: Schema.Array(Schema.Struct({ identifier: Schema.String, bundlePath: Schema.String })),
    }),
  ),
)

const decodeCapabilities = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      capabilities: Schema.Struct({ displays: Schema.Array(Schema.Struct({ scale: Schema.Number })) }),
    }),
  ),
)
