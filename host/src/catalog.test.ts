import { assert, it } from 'vitest'
import type { Accounts } from './catalog.ts'
import { catalogOf, codemodeIn, levelsOf, loopbackAddress, providersOf } from './catalog.ts'
import type { PiModel } from './pi/wire.ts'

function model(provider: string, id: string, extra: Partial<PiModel> = {}): PiModel {
  return {
    provider,
    id,
    name: id.toUpperCase(),
    api: 'openai-completions',
    baseUrl: 'https://api.example.com/v1',
    reasoning: true,
    input: ['text'],
    contextWindow: 1000,
    maxTokens: 100,
    cost: { input: 1, output: 2 },
    ...extra,
  }
}

it('levels follow pi: off alone without reasoning, null mappings removed, xhigh and max only when mapped', () => {
  assert.deepStrictEqual(levelsOf({ reasoning: false }), ['off'])
  assert.deepStrictEqual(levelsOf({ reasoning: true }), ['off', 'minimal', 'low', 'medium', 'high'])
  assert.deepStrictEqual(
    levelsOf({ reasoning: true, thinkingLevelMap: { off: null, minimal: null, xhigh: 'xhigh', max: null } }),
    ['low', 'medium', 'high', 'xhigh'],
  )
})

it('the catalog leaves out decision models and marks routers as virtual without levels', () => {
  const catalog = catalogOf([
    model('p', 'chat', { type: 'chat' }),
    model('p', 'judge', { type: 'classifier' }),
    model('pier', 'auto', { api: 'pi-virtual', baseUrl: '' }),
  ])
  assert.deepStrictEqual(
    [...catalog.values()].map((entry) => [entry.info.id, entry.info.virtual, entry.levels.length]),
    [
      ['chat', false, 5],
      ['auto', true, 0],
    ],
  )
})

it('providers say how they are reached, and subscriptions without a sign-in are listed signed out', () => {
  const catalog = catalogOf([
    model('omlx', 'qwen', { baseUrl: 'http://127.0.0.1:8123/v1' }),
    model('openrouter', 'big'),
    model('inception', 'mercury'),
    model('pier', 'auto', { api: 'pi-virtual', baseUrl: '' }),
  ])
  const accounts: Accounts = {
    stored: new Map([['openrouter', 'oauth']]),
    reachable: new Map([['http://127.0.0.1:8123/v1', true]]),
  }
  const providers = providersOf(catalog, accounts, (ref) => ref.id === 'qwen')
  assert.deepStrictEqual(
    providers
      .slice(0, 3)
      .map((provider) => [provider.id, provider.kind, provider.status, provider.address, provider.via]),
    [
      ['omlx', 'local', 'connected', '127.0.0.1:8123', 'openai-completions'],
      ['openrouter', 'remote', 'signed-in', null, 'Account'],
      ['inception', 'remote', 'signed-in', null, 'API key'],
    ],
  )
  assert.deepStrictEqual(providers[0]?.models, [{ id: 'qwen', name: 'QWEN', contextWindow: 1000, inAuto: true }])
  assert.deepStrictEqual(
    providers.slice(3).map((provider) => [provider.id, provider.status, provider.models.length]),
    [
      ['openai-codex', 'signed-out', 0],
      ['github-copilot', 'signed-out', 0],
      ['kimi-coding', 'signed-out', 0],
      ['meta', 'signed-out', 0],
      ['xai', 'signed-out', 0],
    ],
  )
  const down = providersOf(catalog, { ...accounts, reachable: new Map() }, () => false)
  assert.strictEqual(down[0]?.status, 'not-running')
})

it('a loopback URL gives its address and a remote one none', () => {
  assert.strictEqual(loopbackAddress('http://localhost:1234/v1'), 'localhost:1234')
  assert.strictEqual(loopbackAddress('https://api.example.com'), null)
})

it('defaultTools turns codemode on with +codemode or the plain name, and -codemode wins', () => {
  assert.deepStrictEqual(
    [
      codemodeIn(null),
      codemodeIn(['+codemode']),
      codemodeIn(['read', 'codemode']),
      codemodeIn(['+codemode', '-codemode']),
    ],
    [false, true, true, false],
  )
})
