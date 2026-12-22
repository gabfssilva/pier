import { assert, it } from '@effect/vitest'
import type { ModelInfo, ModelSettings, Provider, ProviderStatus } from '@pier/protocol'
import { draftPercent, type ModelMenu, modelLabel, modelMenu, openGroup } from './models.ts'

it('a model pill names the model, and its level goes to the brain', () => {
  const label = modelLabel({
    selected: { ref: { provider: 'omlx', id: 'qwen' }, name: 'Qwen3.6 35B A3B' },
    level: 'low',
    levels: ['off', 'low'],
    routed: null,
  })
  assert.deepStrictEqual(label, { head: '', name: 'Qwen3.6 35B A3B' })
})

it('a router pill keeps the router before the routed model it shortens', () => {
  const label = modelLabel({
    selected: { ref: { provider: 'pier', id: 'auto' }, name: 'auto' },
    level: 'high',
    levels: ['high'],
    routed: { name: 'Laguna S 2.1', level: 'xhigh' },
  })
  assert.deepStrictEqual(label, { head: 'auto → ', name: 'Laguna S 2.1' })
})

it('a draft takes its text, a fixed cost per image and the whole of other files out of the context window', () => {
  const pdf = { name: 'report.pdf', mimeType: 'application/pdf', data: 'A'.repeat(5_120) }
  const image = { name: 'shot.png', mimeType: 'image/png', data: 'A'.repeat(400_000) }
  assert.strictEqual(draftPercent('', [], 32_000), 0)
  assert.strictEqual(draftPercent('x'.repeat(400), [], 1_000), 10)
  assert.strictEqual(draftPercent('', [pdf], 32_000), 3)
  assert.strictEqual(draftPercent('', [image], 12_000), 10)
  assert.strictEqual(draftPercent('', [pdf], 0), 0)
})

function info(provider: string, id: string, name: string, virtual = false): ModelInfo {
  return {
    provider,
    id,
    name,
    reasoning: true,
    input: ['text'],
    contextWindow: 128_000,
    maxTokens: 8_192,
    cost: { input: 0, output: 0 },
    virtual,
  }
}

function provider(id: string, name: string, status: ProviderStatus): Provider {
  return { id, name, status, kind: 'remote', address: null, via: null, models: [] }
}

const settings: ModelSettings = {
  defaultModel: null,
  defaultLevel: null,
  auto: [],
  lastRoute: null,
  providers: [
    provider('omlx', 'oMLX', 'connected'),
    provider('anthropic', 'Anthropic', 'signed-in'),
    provider('lmstudio', 'LM Studio', 'not-running'),
    provider('openai-codex', 'ChatGPT plan', 'signed-out'),
  ],
  models: [
    info('anthropic', 'claude-opus', 'Claude Opus'),
    info('lmstudio', 'gemma', 'Gemma'),
    info('omlx', 'qwen', 'Qwen3.6 35B A3B'),
    info('pier', 'auto', 'auto', true),
    info('anthropic', 'claude-haiku', 'Claude Haiku'),
    info('omlx', 'laguna', 'Laguna S 2.1'),
  ],
}

/** The menu as names: routers, then each group as its name and its models. */
function names(menu: ModelMenu) {
  return {
    routers: menu.routers.map((choice) => choice.name),
    groups: menu.groups.map((group) => [group.name, group.status, group.models.map((choice) => choice.name)]),
  }
}

it('the model menu groups the models of the providers that are up under their names, routers first', () => {
  const menu = modelMenu(settings, null, '')
  assert.deepStrictEqual(names(menu), {
    routers: ['auto'],
    groups: [
      ['oMLX', 'connected', ['Qwen3.6 35B A3B', 'Laguna S 2.1']],
      ['Anthropic', 'signed-in', ['Claude Opus', 'Claude Haiku']],
    ],
  })
  assert.strictEqual(menu.anyUp, true)
})

it('the model menu keeps the selected model under its provider once the provider is down', () => {
  const menu = modelMenu(settings, { ref: { provider: 'lmstudio', id: 'gemma' }, name: 'Gemma' }, '')
  assert.deepStrictEqual(names(menu).groups.at(-1), ['LM Studio', 'not-running', ['Gemma']])
})

it('the model menu keeps a selected model pi no longer lists, without its details', () => {
  const selected = { ref: { provider: 'openrouter', id: 'kimi' }, name: 'Kimi K2' }
  const menu = modelMenu(settings, selected, '')
  const last = menu.groups.at(-1)
  assert.deepStrictEqual(last, {
    provider: 'openrouter',
    name: 'openrouter',
    status: null,
    models: [{ ref: selected.ref, name: 'Kimi K2', info: null }],
  })
})

it('the model menu filter matches model names, ids and provider names, and drops groups left empty', () => {
  assert.deepStrictEqual(names(modelMenu(settings, null, ' haiku ')), {
    routers: [],
    groups: [['Anthropic', 'signed-in', ['Claude Haiku']]],
  })
  assert.deepStrictEqual(names(modelMenu(settings, null, 'omlx')).groups, [
    ['oMLX', 'connected', ['Qwen3.6 35B A3B', 'Laguna S 2.1']],
  ])
  assert.deepStrictEqual(names(modelMenu(settings, null, 'laguna')).groups, [['oMLX', 'connected', ['Laguna S 2.1']]])
  assert.deepStrictEqual(names(modelMenu(settings, null, 'AUTO')).routers, ['auto'])
})

it('the model menu says when no provider is up, and still offers the routers', () => {
  const down = { ...settings, providers: settings.providers.filter((candidate) => candidate.status === 'signed-out') }
  const menu = modelMenu(down, null, '')
  assert.deepStrictEqual(names(menu), { routers: ['auto'], groups: [] })
  assert.strictEqual(menu.anyUp, false)
})

it("the model picker opens on the selected model's provider, else on the first provider", () => {
  const menu = modelMenu(settings, null, '')
  assert.strictEqual(openGroup(menu, { provider: 'anthropic', id: 'claude-haiku' }), 'anthropic')
  assert.strictEqual(openGroup(menu, { provider: 'pier', id: 'auto' }), 'omlx')
  assert.strictEqual(openGroup(menu, null), 'omlx')
  const down = { provider: 'lmstudio', id: 'gemma' }
  assert.strictEqual(openGroup(modelMenu(settings, { ref: down, name: 'Gemma' }, ''), down), 'lmstudio')
  assert.strictEqual(openGroup({ routers: [], groups: [], anyUp: false }, null), null)
})
