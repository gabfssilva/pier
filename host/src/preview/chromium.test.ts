import { assert, it } from 'vitest'
import type { ChromiumApp } from './chromium.ts'
import { chooseChromium } from './chromium.ts'

const app = (name: string, isolated = true): ChromiumApp => ({
  id: `chromium:${name.toLowerCase()}`,
  name,
  app: `/Applications/${name}.app`,
  isolated,
})

it('the configured browser wins by name; otherwise the first one with a profile of its own, never Arc', () => {
  const arc = app('Arc', false)
  const edge = app('Microsoft Edge')
  assert.strictEqual(chooseChromium([arc, edge], null), edge)
  assert.strictEqual(chooseChromium([arc, edge], 'arc'), arc)
  assert.isNull(chooseChromium([arc], null))
  assert.isNull(chooseChromium([edge], 'Brave Browser'))
})
