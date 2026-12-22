import { assert, it } from '@effect/vitest'
import { advance, ended, managedPhase, nextNotice, pierBlocked, pierSource, startedRun } from './plan.ts'

it('a managed update downloads while staged packages are unpacked, measured against the lockfile', () => {
  assert.deepStrictEqual(managedPhase({ unpacked: 30, locked: 120, stagedBin: false, released: false }), {
    step: 'download',
    progress: 0.25,
  })
  assert.deepStrictEqual(managedPhase({ unpacked: null, locked: null, stagedBin: false, released: false }), {
    step: 'download',
    progress: null,
  })
})

it('a staged pi bin means pi is smoke-testing the release, and a moved release means it is activating it', () => {
  assert.strictEqual(managedPhase({ unpacked: 120, locked: 120, stagedBin: true, released: false }).step, 'verify')
  assert.strictEqual(managedPhase({ unpacked: null, locked: null, stagedBin: false, released: true }).step, 'install')
})

it('download progress stays below whole until the bins are linked', () => {
  assert.strictEqual(managedPhase({ unpacked: 130, locked: 120, stagedBin: false, released: false }).progress, 0.99)
})

const resolve = (entry: string) => (entry.startsWith('/') ? entry : `/agent/${entry}`)

it('pier installed from npm can update itself, pinned or not', () => {
  for (const entry of ['npm:@gabfssilva/pier', 'npm:@gabfssilva/pier@0.2.0']) {
    const source = pierSource(['npm:other', entry], resolve, '/agent/npm/node_modules/@gabfssilva/pier')
    assert.deepStrictEqual(source, { _tag: 'Npm', source: entry })
    assert.isNull(pierBlocked(source, '/home/me/.pier/package'))
  }
})

it('a package with a longer name is not pier', () => {
  assert.deepStrictEqual(pierSource(['npm:@gabfssilva/pier-extra'], resolve, '/x'), { _tag: 'None' })
})

it('pier from the folder a Mac shipped says the Mac updates it', () => {
  const source = pierSource(['/home/me/.pier/package'], resolve, '/home/me/.pier/package')
  assert.strictEqual(pierBlocked(source, '/home/me/.pier/package'), 'Managed by the Mac')
})

it('pier from another local folder updates with that folder', () => {
  const source = pierSource(['../../src/pier/pi-package'], () => '/src/pier/pi-package', '/src/pier/pi-package')
  assert.strictEqual(pierBlocked(source, '/home/me/.pier/package'), 'Runs from /src/pier/pi-package')
})

it('a newer pier is announced until that version is seen', () => {
  const versions = { pi: '1.8.0', pier: '0.1.0', pierLatest: '0.2.0' }
  assert.deepStrictEqual(nextNotice(null, versions, null), { _tag: 'PierAvailable', version: '0.2.0' })
  assert.isNull(nextNotice(null, versions, 'PierAvailable:0.2.0'))
  assert.deepStrictEqual(nextNotice(null, { ...versions, pierLatest: '0.3.0' }, 'PierAvailable:0.2.0'), {
    _tag: 'PierAvailable',
    version: '0.3.0',
  })
})

it('an updated pi keeps its notice until it is seen, while pi runs that version', () => {
  const ready = { _tag: 'PiReady', version: '1.9.0' } as const
  assert.deepStrictEqual(nextNotice(ready, { pi: '1.9.0', pier: '0.1.0', pierLatest: '0.2.0' }, null), ready)
  assert.isNull(nextNotice(ready, { pi: '1.8.0', pier: '0.1.0', pierLatest: null }, null))
})

it('an installed pier is announced until the restarted host runs it', () => {
  const ready = { _tag: 'PierReady', version: '0.2.0' } as const
  assert.deepStrictEqual(nextNotice(ready, { pi: '1.9.0', pier: '0.1.0', pierLatest: '0.2.0' }, null), ready)
  assert.isNull(nextNotice(ready, { pi: '1.9.0', pier: '0.2.0', pierLatest: '0.2.0' }, null))
})

it('advancing ends the steps before, timing each from when it went live', () => {
  const run = startedRun('1.8.0', '1.9.0', 'releases/1.9.0')
  const downloading = advance(run, 'download', 0.4, 1_000, new Map([['check', 400]]))
  assert.deepStrictEqual(downloading.steps.check, { state: 'done', took: 600, progress: null })
  assert.deepStrictEqual(downloading.steps.download, { state: 'live', took: null, progress: 0.4 })
  assert.strictEqual(downloading.steps.verify.state, 'queued')

  const installing = advance(
    downloading,
    'install',
    null,
    3_000,
    new Map([
      ['check', 400],
      ['download', 1_000],
    ]),
  )
  assert.deepStrictEqual(installing.steps.check, downloading.steps.check)
  assert.strictEqual(installing.steps.download.took, 2_000)
  assert.strictEqual(installing.steps.verify.state, 'done')
})

it('a failed run marks the live step failed and leaves the rest queued', () => {
  const run = advance(startedRun('1.8.0', '1.9.0', 't'), 'download', null, 10, new Map([['check', 0]]))
  const failed = ended(
    run,
    { _tag: 'Failed', message: 'offline' },
    20,
    new Map([
      ['check', 0],
      ['download', 10],
    ]),
  )
  assert.strictEqual(failed.steps.download.state, 'failed')
  assert.strictEqual(failed.steps.verify.state, 'queued')
  assert.deepStrictEqual(failed.outcome, { _tag: 'Failed', message: 'offline' })
})

it('an installed run finishes every step', () => {
  const run = advance(startedRun('0.1.0', '0.2.0', 't'), 'install', null, 50, new Map([['check', 0]]))
  const done = ended(
    run,
    { _tag: 'Installed', took: 80 },
    80,
    new Map([
      ['check', 0],
      ['install', 50],
    ]),
  )
  assert.isTrue(Object.values(done.steps).every((step) => step.state === 'done'))
  assert.strictEqual(done.steps.install.took, 30)
})
