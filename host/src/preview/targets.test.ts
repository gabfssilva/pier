import { ThreadId } from '@pier/protocol'
import { assert, describe, it } from 'vitest'
import type { Hold, Model } from './targets.ts'
import { EMPTY_MODEL, mayUse, profileOf, releaseFinished, resolveTarget, targetsOf, viewOf } from './targets.ts'

const one = ThreadId.make('thread-1')
const two = ThreadId.make('thread-2')

const model: Model = {
  ...EMPTY_MODEL,
  home: '/Users/me/.pier',
  chromium: { id: 'chromium:edge', name: 'Edge', app: '/Applications/Microsoft Edge.app', isolated: true },
  safari: true,
  simulator: { udid: 'U1', name: 'iPhone 17 Pro', runtime: 'iOS 27.2', booted: false, deviceType: 'iPhone17Pro' },
  android: { serial: null, avd: 'Pixel_9_API_35', name: 'Pixel 9' },
  folders: new Map([[one, '/Users/me/.pier/worktrees/gradientmail/fix-mailbox']]),
}

describe('targetsOf', () => {
  it('offers the built-in browser, the configured Chromium, Safari, the simulator and the Android device in order', () => {
    assert.deepStrictEqual(
      targetsOf(model, one).map((target) => target.id),
      ['builtin', 'chromium:edge', 'safari', 'simulator:U1', 'android:avd:Pixel_9_API_35'],
    )
  })

  it('leaves out what the Mac does not have', () => {
    assert.deepStrictEqual(
      targetsOf({ ...EMPTY_MODEL, home: '/h' }, one).map((target) => target.id),
      ['builtin'],
    )
  })
})

describe('profileOf', () => {
  it('a worktree pier made belongs to its project, any other folder to its own name', () => {
    assert.strictEqual(
      profileOf('/Users/me/.pier/worktrees/gradientmail/fix-mailbox', '/Users/me/.pier'),
      'gradientmail',
    )
    assert.strictEqual(profileOf('/Users/me/code/gradientmail/', '/Users/me/.pier'), 'gradientmail')
    assert.strictEqual(profileOf('', '/Users/me/.pier'), 'pier')
  })
})

describe('resolveTarget', () => {
  it('finds a target by id, by name or by an alias of its kind, ignoring case', () => {
    assert.strictEqual(resolveTarget(model, one, 'browser', 'EDGE')?.id, 'chromium:edge')
    assert.strictEqual(resolveTarget(model, one, 'browser', 'chrome')?.id, 'chromium:edge')
    assert.strictEqual(resolveTarget(model, one, 'browser', 'safari')?.id, 'safari')
    assert.strictEqual(resolveTarget(model, one, 'device', 'iphone')?.id, 'simulator:U1')
    assert.strictEqual(
      resolveTarget(model, one, 'device', 'android:avd:Pixel_9_API_35')?.id,
      'android:avd:Pixel_9_API_35',
    )
  })

  it('never answers a browser call with a device, or a name nothing has', () => {
    assert.isNull(resolveTarget(model, one, 'browser', 'iphone'))
    assert.isNull(resolveTarget(model, one, 'device', 'firefox'))
  })

  it('without a name, takes the thread selection of that kind, else the first that can run', () => {
    const selected = { ...model, selected: new Map([[one, 'safari']]) }
    assert.strictEqual(resolveTarget(selected, one, 'browser', null)?.id, 'safari')
    assert.strictEqual(resolveTarget(selected, two, 'browser', null)?.id, 'chromium:edge')
    assert.strictEqual(resolveTarget(selected, one, 'device', null)?.id, 'simulator:U1')
  })

  it('takes the built-in browser by default only while a desktop window can run it', () => {
    const bare = { ...EMPTY_MODEL, home: '/h' }
    assert.isNull(resolveTarget(bare, one, 'browser', null))
    assert.strictEqual(resolveTarget({ ...bare, bridges: 1 }, one, 'browser', null)?.id, 'builtin')
  })
})

describe('holds', () => {
  const agent = (threadId: ThreadId): Hold => ({ holder: 'agent', threadId })

  it('pi waits while the user or pi of another thread holds the target, not for its own hold', () => {
    const holds = new Map<string, Hold>([
      ['simulator:U1', agent(one)],
      ['thread-1/safari', { holder: 'user', threadId: one }],
    ])
    assert.isTrue(mayUse(holds, 'simulator:U1', one))
    assert.isFalse(mayUse(holds, 'simulator:U1', two))
    assert.isFalse(mayUse(holds, 'thread-1/safari', one))
    assert.isTrue(mayUse(holds, 'android:avd:x', two))
  })

  it('a thread that stopped working releases what pi held; the user keeps control', () => {
    const holds = new Map<string, Hold>([
      ['simulator:U1', agent(one)],
      ['thread-2/chromium:edge', agent(two)],
      ['thread-1/safari', { holder: 'user', threadId: one }],
    ])
    assert.deepStrictEqual(
      [...releaseFinished(holds, (threadId) => threadId === two).keys()],
      ['thread-2/chromium:edge', 'thread-1/safari'],
    )
  })
})

describe('viewOf', () => {
  it('a browser is per thread and a device is shared, and each shows its holder, state and what it needs', () => {
    const shared = {
      ...model,
      bridges: 1,
      simulatorSetup: { _tag: 'Installable', tool: 'AXe' } as const,
      states: new Map([['simulator:U1', { _tag: 'Starting' } as const]]),
      holds: new Map<string, Hold>([
        ['simulator:U1', { holder: 'agent', threadId: one }],
        ['thread-1/chromium:edge', { holder: 'user', threadId: one }],
      ]),
      selected: new Map([[one, 'simulator:U1']]),
    }
    const view = viewOf(shared, two)
    const byId = new Map(view.targets.map((target) => [target.target.id, target]))
    assert.strictEqual(view.selected, 'builtin')
    assert.strictEqual(byId.get('builtin')?.state._tag, 'On')
    assert.strictEqual(byId.get('chromium:edge')?.holder, null)
    assert.strictEqual(byId.get('simulator:U1')?.holder, 'agent')
    assert.strictEqual(byId.get('simulator:U1')?.state._tag, 'Starting')
    assert.strictEqual(byId.get('safari')?.state._tag, 'Off')
    assert.strictEqual(byId.get('simulator:U1')?.setup?._tag, 'Installable')
    assert.isNull(byId.get('chromium:edge')?.setup)
    assert.strictEqual(viewOf(shared, one).selected, 'simulator:U1')
  })
})
