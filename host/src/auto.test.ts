import { assert, it } from 'vitest'
import type { AutoConfig } from './auto.ts'
import { defaultAutoConfig, originOf, routeAuto } from './auto.ts'

const local = { provider: 'omlx', id: 'qwen' }
const remote = { provider: 'openrouter', id: 'big' }

const config: AutoConfig = {
  rules: [
    { condition: 'trigger', model: remote, level: 'high' },
    { condition: 'agent', model: local, level: 'low' },
    { condition: 'otherwise', model: local, level: 'medium' },
  ],
  inAuto: [local],
}

it('the first rule for the origin picks the model and level', () => {
  assert.deepStrictEqual(routeAuto(config, 'agent'), { condition: 'agent', model: local, level: 'low' })
})

it('a rule whose model is not in auto is skipped for the otherwise rule', () => {
  assert.deepStrictEqual(routeAuto(config, 'trigger'), { condition: 'otherwise', model: local, level: 'medium' })
})

it('without a rule for a model in auto there is no route', () => {
  assert.strictEqual(routeAuto({ ...config, inAuto: [] }, 'otherwise'), null)
})

it('a missing file routes everything to the default model at its level', () => {
  assert.deepStrictEqual(routeAuto(defaultAutoConfig(local, 'xhigh'), 'trigger'), {
    condition: 'otherwise',
    model: local,
    level: 'xhigh',
  })
  assert.deepStrictEqual(defaultAutoConfig(null, null), { rules: [], inAuto: [] })
})

it('the origin comes from --pier-origin and anything else is otherwise', () => {
  assert.deepStrictEqual(
    [originOf('trigger'), originOf('agent'), originOf(undefined), originOf('x')],
    ['trigger', 'agent', 'otherwise', 'otherwise'],
  )
})
