import { inflateSync } from 'node:zlib'
import { assert, it } from '@effect/vitest'
import { ThreadId } from '@pier/protocol'
import { Option } from 'effect'
import { decodeManifest, iconPng, isAppId, pageHtml, slugOf, viewAppFiles, webManifest } from './files.ts'

it('an app’s folder is its name in lowercase words joined by dashes', () => {
  assert.strictEqual(slugOf('CI time by job', new Set()), 'ci-time-by-job')
  assert.strictEqual(slugOf('Café — résumé!', new Set()), 'cafe-resume')
  assert.strictEqual(slugOf('!!!', new Set()), 'app')
})

it('a name already taken gets a number', () => {
  assert.strictEqual(slugOf('Watchlist', new Set(['watchlist', 'watchlist-2'])), 'watchlist-3')
})

it('only folder names that are safe in a URL are apps', () => {
  assert.isTrue(isAppId('ci-pulse'))
  assert.isFalse(isAppId('../etc'))
  assert.isFalse(isAppId('Upper'))
  assert.isFalse(isAppId('tailnet.json'))
})

it('a saved view reads the view from its thread and keeps the copy it was saved with', () => {
  const view = { id: 'ci', title: 'CI time by job', blocks: [{ type: 'text' as const, text: 'Hi' }] }
  const files = viewAppFiles({
    name: 'CI time by job',
    color: 'coral',
    thread: ThreadId.make('t1'),
    threadTitle: 'Why CI got slower',
    viewId: 'ci',
    view,
    createdAt: 1,
  })
  const manifest = Option.getOrThrow(decodeManifest(files['app.json'] ?? ''))
  assert.deepStrictEqual(manifest.scopes, ['view.read'])
  assert.deepStrictEqual(manifest.from, { thread: 't1', title: 'Why CI got slower' })
  assert.include(files['App.tsx'], `useCall('view.read', SOURCE, { every: 5000 })`)
  assert.include(files['App.tsx'], '"title": "CI time by job"')
  assert.include(files['AGENTS.md'], '@pier/app')
})

it('the page escapes the app’s name', () => {
  assert.include(pageHtml('<b>&', 'teal', 'v1'), '<title>&#60;b&#62;&#38;</title>')
})

it('the manifest makes the app’s own origin its scope', () => {
  const manifest: unknown = JSON.parse(webManifest('CI Pulse', 'coral'))
  assert.deepInclude(manifest, { scope: './', start_url: './', display: 'standalone', theme_color: '#e5603e' })
})

it('the icon is a PNG of the requested size with the colour in its middle', () => {
  const png = iconPng('coral', 192)
  assert.deepStrictEqual([...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10])
  const view = new DataView(png.buffer, png.byteOffset)
  assert.strictEqual(view.getUint32(16), 192)
  assert.strictEqual(view.getUint32(20), 192)
  const idatLength = view.getUint32(33)
  const raw = inflateSync(png.subarray(41, 41 + idatLength))
  const row = 1 + 192 * 3
  const middle = 96 * row + 1 + 96 * 3
  assert.deepStrictEqual([...raw.subarray(middle, middle + 3)], [0xe5, 0x60, 0x3e])
  assert.deepStrictEqual([...raw.subarray(1, 4)], [255, 255, 255])
})
