import { assert, it } from 'vitest'
import { keyEvent, normalizeUrl, seconds } from './browser.ts'
import { webDriverKeys } from './safari.ts'

it('a URL without a scheme gets http for local servers and https for the rest', () => {
  assert.strictEqual(normalizeUrl(' localhost:5173/mailbox '), 'http://localhost:5173/mailbox')
  assert.strictEqual(normalizeUrl('127.0.0.1:8080'), 'http://127.0.0.1:8080')
  assert.strictEqual(normalizeUrl('devbox:3000/x'), 'http://devbox:3000/x')
  assert.strictEqual(normalizeUrl('example.com/a'), 'https://example.com/a')
  assert.strictEqual(normalizeUrl('about:blank'), 'about:blank')
})

it('durations read in milliseconds below a second', () => {
  assert.strictEqual(seconds(7.4), '7 ms')
  assert.strictEqual(seconds(2049), '2.0 s')
})

it('key names become the events a keyboard sends; a shortcut types nothing', () => {
  assert.deepStrictEqual(keyEvent('Enter'), { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r', modifiers: 0 })
  assert.deepStrictEqual(keyEvent('Meta+a'), { key: 'a', code: 'KeyA', keyCode: 65, text: null, modifiers: 4 })
  assert.deepStrictEqual(keyEvent('Shift+1'), { key: '1', code: 'Digit1', keyCode: 49, text: '1', modifiers: 8 })
  assert.deepStrictEqual(keyEvent('Control++'), { key: '+', code: '', keyCode: 43, text: null, modifiers: 2 })
})

it('WebDriver gets the modifiers it holds first, then the key', () => {
  assert.deepStrictEqual(webDriverKeys('Meta+Shift+z'), ['', '', 'z'])
  assert.deepStrictEqual(webDriverKeys('ArrowDown'), [''])
})
