import { assert, it } from 'vitest'
import type { SimDevice } from './simulator.ts'
import { parseSimulators, pickSimulator } from './simulator.ts'

const device = (udid: string, name: string, runtime: string, booted = false): SimDevice => ({
  udid,
  name,
  runtime,
  booted,
  deviceType: `com.apple.CoreSimulator.SimDeviceType.${name.replaceAll(' ', '-')}`,
})

it('simctl listings keep iOS runtimes only, newest first, and name them like iOS 27.2', () => {
  const entry = (udid: string, name: string, state = 'Shutdown') => ({
    udid,
    name,
    state,
    deviceTypeIdentifier: `com.apple.CoreSimulator.SimDeviceType.${name.replaceAll(' ', '-')}`,
  })
  const json = JSON.stringify({
    devices: {
      'com.apple.CoreSimulator.SimRuntime.iOS-27-0': [entry('A', 'iPhone 17')],
      'com.apple.CoreSimulator.SimRuntime.watchOS-12-0': [entry('W', 'Apple Watch Ultra')],
      'com.apple.CoreSimulator.SimRuntime.iOS-27-2': [entry('B', 'iPhone 18 Pro', 'Booted')],
    },
  })
  assert.deepStrictEqual(parseSimulators(json), [
    device('B', 'iPhone 18 Pro', 'iOS 27.2', true),
    device('A', 'iPhone 17', 'iOS 27.0'),
  ])
  assert.deepStrictEqual(parseSimulators('xcrun: error'), [])
})

it('the tab keeps its simulator, else a booted iPhone, else the newest iPhone Pro, else any iPhone', () => {
  const ipad = device('P', 'iPad Pro 13-inch', 'iOS 27.2', true)
  const old = device('O', 'iPhone 16 Pro', 'iOS 27.2')
  const pro = device('N', 'iPhone 17 Pro', 'iOS 27.2')
  const plain = device('E', 'iPhone 17e', 'iOS 27.2')
  const booted = device('B', 'iPhone 17', 'iOS 27.0', true)
  assert.strictEqual(pickSimulator([ipad, old, pro, booted], 'O'), old)
  assert.strictEqual(pickSimulator([ipad, old, pro, booted], 'gone'), booted)
  assert.strictEqual(pickSimulator([ipad, old, pro, plain], null), pro)
  assert.strictEqual(pickSimulator([ipad, plain], null), plain)
  assert.isNull(pickSimulator([], null))
})
