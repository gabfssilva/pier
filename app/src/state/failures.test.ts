import { assert, it } from '@effect/vitest'
import type { ModelInfo, ModelSettings, Provider, Turn } from '@pier/protocol'
import { failureOf, fallbackFor } from './failures.ts'

function model(provider: string, id: string, virtual = false): ModelInfo {
  return {
    provider,
    id,
    name: id,
    reasoning: false,
    input: ['text'],
    contextWindow: 1000,
    maxTokens: 100,
    cost: { input: 0, output: 0 },
    virtual,
  }
}

function provider(id: string, status: Provider['status'], kind: Provider['kind'], address: string | null): Provider {
  return { id, name: id.toUpperCase(), status, kind, address, via: null, models: [] }
}

const settings: ModelSettings = {
  defaultModel: { provider: 'omlx', id: 'laguna' },
  defaultLevel: null,
  auto: [{ condition: 'otherwise', model: { provider: 'mercury', id: 'm3' }, level: 'off' }],
  lastRoute: null,
  providers: [
    provider('omlx', 'not-running', 'local', '127.0.0.1:8123'),
    provider('mercury', 'signed-in', 'remote', null),
    provider('copilot', 'signed-in', 'subscription', null),
  ],
  models: [model('pier', 'auto', true), model('omlx', 'laguna'), model('copilot', 'gpt'), model('mercury', 'm3')],
}

function turn(status: Turn['status'], provider: string | null, error: string | null): Turn {
  return {
    id: 't',
    entryId: null,
    prompt: 'go',
    attachments: [],
    steered: false,
    steps: [],
    answer: '',
    status,
    error,
    model: null,
    provider,
    startedAt: 0,
    durationMs: 1,
  }
}

it('a turn a local server did not answer offers a model of a provider that is up', () => {
  const failure = failureOf(turn('failed', 'omlx', 'Connection error.'), 4, settings)
  assert.strictEqual(failure?._tag, 'Unreachable')
  assert.strictEqual(failure?._tag === 'Unreachable' ? failure.fallback?.id : null, 'm3')
})

it('an expired subscription asks for a sign-in, and other errors stay errors', () => {
  assert.strictEqual(failureOf(turn('failed', 'copilot', '401 token expired'), 1, settings)?._tag, 'SignIn')
  assert.strictEqual(failureOf(turn('failed', 'mercury', '400 bad request'), 1, settings)?._tag, 'Error')
  assert.deepStrictEqual(failureOf(turn('exited', null, 'Killed: 9'), 4, settings), {
    _tag: 'Exited',
    turn: 4,
    log: 'Killed: 9',
  })
  assert.strictEqual(failureOf(turn('done', 'omlx', null), 1, settings), null)
})

it('the fallback prefers the default model, then the auto rules, never a router or the provider that is down', () => {
  assert.strictEqual(fallbackFor('omlx', settings)?.id, 'm3')
  assert.strictEqual(fallbackFor('mercury', { ...settings, auto: [] })?.id, 'gpt')
})
