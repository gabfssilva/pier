import { assert, it } from 'vitest'
import { parseSession } from './session.ts'

function lines(...records: readonly unknown[]): string {
  return records.map((record) => JSON.stringify(record)).join('\n')
}

const header = { type: 'session', version: 3, id: 's1', timestamp: '2026-12-08T10:00:00Z', cwd: '/w/api' }
const user = (id: string, parentId: string | null, text: string) => ({
  type: 'message',
  id,
  parentId,
  timestamp: '2026-12-08T10:00:00Z',
  message: { role: 'user', content: text, timestamp: 0 },
})

it('the view follows the branch that ends at the last entry written', () => {
  const session = parseSession(
    lines(
      header,
      user('u1', null, 'first'),
      user('u2', 'u1', 'abandoned branch'),
      {
        type: 'model_change',
        id: 'm1',
        parentId: 'u1',
        timestamp: '2026-12-08T10:00:00Z',
        provider: 'p',
        modelId: 'x',
      },
      user('u3', 'm1', 'current branch'),
    ),
  )
  assert.deepStrictEqual(
    session?.entries.map((entry) => entry.id),
    ['u1', 'm1', 'u3'],
  )
})

it('lines that are not JSON are skipped and a file without a header is not a session', () => {
  assert.strictEqual(parseSession(`${lines(header, user('u1', null, 'hi'))}\n{broken`)?.entries.length, 1)
  assert.strictEqual(parseSession(lines(user('u1', null, 'hi'))), null)
})

it('a parent cycle does not loop forever', () => {
  const session = parseSession(lines(header, user('a', 'b', 'one'), user('b', 'a', 'two')))
  assert.strictEqual(session?.entries.length, 2)
})

it('usage counts the responses of every branch, as pi counts it', () => {
  const answer = (id: string, parentId: string, cost: number) => ({
    type: 'message',
    id,
    parentId,
    timestamp: '2026-12-08T10:00:00Z',
    message: {
      role: 'assistant',
      content: [],
      provider: 'p',
      model: 'm',
      stopReason: 'stop',
      timestamp: 0,
      usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { total: cost } },
    },
  })
  const session = parseSession(
    lines(header, user('u1', null, 'q'), answer('a1', 'u1', 0.25), user('u2', 'u1', 'other'), answer('a2', 'u2', 0.5)),
  )
  assert.deepStrictEqual(session?.usage, { input: 20, output: 10, cost: 0.75 })
})
