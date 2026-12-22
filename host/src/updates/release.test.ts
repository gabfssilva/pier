import { assert, it } from '@effect/vitest'
import { appAsset, assetUrl, digestOf, macArch } from './release.ts'

const digest = 'a'.repeat(64)
const other = 'b'.repeat(64)

it('the manifest gives the digest of the asset it lists', () => {
  const manifest = `${other}  pier-0.2.0.tgz\n${digest}  pier-0.2.0-mac-arm64.zip\n`
  assert.strictEqual(digestOf(manifest, 'pier-0.2.0-mac-arm64.zip'), digest)
})

it('the manifest accepts the binary marker shasum writes', () => {
  assert.strictEqual(digestOf(`${digest} *pier-0.2.0-mac-x64.zip`, 'pier-0.2.0-mac-x64.zip'), digest)
})

it('an asset the manifest does not list has no digest', () => {
  assert.isNull(digestOf(`${digest}  pier-0.2.0-mac-arm64.zip`, 'pier-0.2.0-mac-x64.zip'))
})

it('a line with a malformed digest is ignored', () => {
  assert.isNull(digestOf('abc  pier-0.2.0-mac-arm64.zip', 'pier-0.2.0-mac-arm64.zip'))
})

it('assets are fetched from the release tagged with the version', () => {
  assert.strictEqual(
    assetUrl('https://github.com/gabfssilva/pier/releases/', '0.2.0', appAsset('0.2.0', 'arm64')),
    'https://github.com/gabfssilva/pier/releases/download/v0.2.0/pier-0.2.0-mac-arm64.zip',
  )
})

it('only the architectures pier.app is built for are recognised', () => {
  assert.strictEqual(macArch('arm64'), 'arm64')
  assert.strictEqual(macArch('x64'), 'x64')
  assert.isNull(macArch('ia32'))
})
