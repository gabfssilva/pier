import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import type { TargetState } from '@pier/protocol'
import { Effect, FileSystem, Path, Ref } from 'effect'
import type { AndroidDevice } from './android.ts'
import {
  androidDevices,
  avdName,
  emulatorPort,
  inputText,
  makeAndroids,
  parseAdbDevices,
  parseAvds,
  parseDensity,
  parsePackages,
  pickAndroid,
} from './android.ts'

describe('adb output', () => {
  it('online devices keep their model; offline and unauthorized ones are not online', () => {
    const text = [
      'List of devices attached',
      'emulator-5554          device product:sdk_gphone64_arm64 model:sdk_gphone64_arm64 device:emu64a',
      'R58M123ABC             device usb:1-1 product:beyond1 model:SM_G973F device:beyond1',
      '0123456789ABCDEF       unauthorized usb:1-2',
      '',
    ].join('\n')
    assert.deepStrictEqual(parseAdbDevices(text), [
      { serial: 'emulator-5554', online: true, model: 'sdk gphone64 arm64' },
      { serial: 'R58M123ABC', online: true, model: 'SM G973F' },
      { serial: '0123456789ABCDEF', online: false, model: null },
    ])
  })

  it('the AVD list skips the warnings the emulator prints first', () => {
    assert.deepStrictEqual(parseAvds('INFO    | Storing crashdata in: /tmp/x\nPixel_9_API_35\nTablet.2\n'), [
      'Pixel_9_API_35',
      'Tablet.2',
    ])
    assert.strictEqual(avdName('Pixel_9_API_35'), 'Pixel 9')
  })

  it('the density override wins over the physical density', () => {
    assert.strictEqual(parseDensity('Physical density: 420\nOverride density: 320\n'), 320)
    assert.strictEqual(parseDensity('Physical density: 420\n'), 420)
    assert.isNull(parseDensity('error: no devices'))
  })

  it('installed packages come from pm list packages', () => {
    assert.deepStrictEqual(
      [...parsePackages('package:com.android.chrome\npackage:dev.grad.mail\n\n')],
      ['com.android.chrome', 'dev.grad.mail'],
    )
  })
})

describe('devices', () => {
  const adb = parseAdbDevices('emulator-5556 device model:sdk\nR58M123ABC device model:SM_G973F\n')

  it('running emulators show their AVD, phones their model, and AVDs that are off come last', () => {
    const devices = androidDevices(adb, new Map([['emulator-5556', 'Pixel_9_API_35']]), ['Pixel_9_API_35', 'Tablet'])
    assert.deepStrictEqual(devices, [
      { serial: 'emulator-5556', avd: 'Pixel_9_API_35', name: 'Pixel 9' },
      { serial: 'R58M123ABC', avd: null, name: 'SM G973F' },
      { serial: null, avd: 'Tablet', name: 'Tablet' },
    ])
  })

  it('the tab keeps its device, else offers a running one, else the first emulator', () => {
    const off: AndroidDevice = { serial: null, avd: 'Tablet', name: 'Tablet' }
    const phone: AndroidDevice = { serial: 'R58', avd: null, name: 'Phone' }
    assert.strictEqual(pickAndroid([off, phone], 'avd:Tablet'), off)
    assert.strictEqual(pickAndroid([off, phone], null), phone)
    assert.strictEqual(pickAndroid([off], 'serial:gone'), off)
    assert.isNull(pickAndroid([], null))
  })

  it('a new emulator takes the first even port from 5554 that no running one has', () => {
    assert.strictEqual(emulatorPort([]), 5554)
    assert.strictEqual(emulatorPort(['emulator-5554', 'emulator-5558', 'R58']), 5556)
  })

  it('typed text is one shell word whose spaces input text reads from %s', () => {
    assert.strictEqual(inputText("it's done"), `'it'\\''s%sdone'`)
  })
})

/**
 * An `adb` that logs each command line and answers like an emulator with density 420 (2.625 pixels per dp) running
 * Pixel_9_API_35; installing adds the package `dev.grad.mail`.
 */
const FAKE_ADB = `#!/bin/sh
here=$(dirname "$0")
echo "$*" >> "$here/calls.log"
case "$*" in
  "devices -l") printf 'List of devices attached\\nemulator-5554 device product:sdk model:sdk_gphone64 device:emu64a\\n' ;;
  "-s emulator-5554 emu avd name") printf 'Pixel_9_API_35\\nOK\\n' ;;
  "-s emulator-5554 shell wm density") printf 'Physical density: 420\\n' ;;
  "-s emulator-5554 shell pm list packages")
    printf 'package:com.android.chrome\\n'
    if [ -f "$here/installed" ]; then printf 'package:dev.grad.mail\\n'; fi ;;
  "-s emulator-5554 install -r /tmp/gradientmail.apk") touch "$here/installed"; printf 'Success\\n' ;;
  "-s emulator-5554 shell cat /sdcard/pier-window.xml")
    printf '<hierarchy><node text="Load more" class="android.widget.Button" content-desc="" bounds="[105,1260][420,1365]"/></hierarchy>' ;;
  "-s emulator-5554 shell input text 'no'") echo "error: closed" >&2; exit 1 ;;
esac
`

it.effect('the Android driver turns taps, typing, keys, links, installs and screen reads into adb commands', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const folder = yield* fs.makeTempDirectoryScoped()
    const adb = path.join(folder, 'adb')
    yield* fs.writeFileString(adb, FAKE_ADB)
    yield* fs.chmod(adb, 0o755)
    const reports = yield* Ref.make<readonly TargetState[]>([])
    const androids = yield* makeAndroids({ adb, emulator: null }, (_, state) =>
      Ref.update(reports, (list) => [...list, state]),
    )

    const [device] = yield* androids.list
    assert.deepStrictEqual(device, { serial: 'emulator-5554', avd: 'Pixel_9_API_35', name: 'Pixel 9' })
    if (device === undefined) return
    const phone = androids.driver(device)
    yield* phone.tap(100, 200)
    yield* phone.swipe({ x: 10, y: 400 }, { x: 10, y: 100 }, 300)
    yield* phone.typeText('hello world')
    yield* phone.press('back')
    yield* phone.openUrl('http://10.0.2.2:5173/mailbox')
    yield* phone.launch('dev.grad.mail')
    const installed = yield* phone.install('/tmp/gradientmail.apk')
    const elements = yield* phone.elements
    const failed = yield* Effect.flip(phone.typeText('no'))

    assert.strictEqual(installed, 'dev.grad.mail')
    assert.deepStrictEqual(elements, [
      { kind: 'Button', label: 'Load more', value: '', x: 40, y: 480, width: 120, height: 40 },
    ])
    assert.strictEqual(failed.message, 'Could not type: error: closed')
    assert.deepStrictEqual(yield* Ref.get(reports), [{ _tag: 'On', page: null, app: 'gradientmail.apk' }])
    const calls = (yield* fs.readFileString(path.join(folder, 'calls.log'))).trim().split('\n')
    assert.deepStrictEqual(calls, [
      'devices -l',
      '-s emulator-5554 emu avd name',
      '-s emulator-5554 shell wm density',
      '-s emulator-5554 shell input tap 263 525',
      '-s emulator-5554 shell input swipe 26 1050 26 263 300',
      "-s emulator-5554 shell input text 'hello%sworld'",
      '-s emulator-5554 shell input keyevent 4',
      "-s emulator-5554 shell am start -a android.intent.action.VIEW -d 'http://10.0.2.2:5173/mailbox'",
      "-s emulator-5554 shell monkey -p 'dev.grad.mail' -c android.intent.category.LAUNCHER 1",
      '-s emulator-5554 shell pm list packages',
      '-s emulator-5554 install -r /tmp/gradientmail.apk',
      '-s emulator-5554 shell pm list packages',
      '-s emulator-5554 shell uiautomator dump /sdcard/pier-window.xml',
      '-s emulator-5554 shell cat /sdcard/pier-window.xml',
      "-s emulator-5554 shell input text 'no'",
    ])
  }).pipe(Effect.provide(NodeServices.layer)),
)
