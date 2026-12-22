import { assert, it } from '@effect/vitest'
import type { Step, Turn } from '@pier/protocol'
import { ThreadId } from '@pier/protocol'
import { NO_USAGE } from '../pi/session.ts'
import type { LiveThread } from '../thread/live.ts'
import { fromHistory } from '../thread/live.ts'
import { childRow, topCall } from './rows.ts'

const id = ThreadId.make('child')
const link = { parent: 'p', call: 'call-7/2', name: 'bisect', instructions: '', tools: null }
const base: LiveThread = { ...fromHistory(id, '/w/api', { entries: [], usage: NO_USAGE }), agent: link }

function turn(status: Turn['status'], steps: readonly Step[], answer = '', error: string | null = null): Turn {
  return {
    id: 't1',
    entryId: null,
    prompt: 'Find the slow commit',
    attachments: [],
    steered: false,
    steps,
    answer,
    status,
    error,
    model: null,
    provider: null,
    startedAt: 1000,
    durationMs: status === 'working' ? null : 200_000,
  }
}

function tool(name: string, summary: string, status: 'running' | 'done'): Step {
  return {
    _tag: 'Tool',
    id: `${name}-1`,
    name,
    summary,
    status,
    startedAt: 1000,
    durationMs: null,
    output: '',
    edit: null,
    script: null,
    view: null,
  }
}

const name = () => 'Laguna S 2.1'

it('a queued child waits for a slot and has not started', () => {
  const row = childRow(id, { ...base, queued: true }, name)
  assert.deepStrictEqual([row.status, row.line, row.startedAt, row.call], ['queued', 'Queued', null, 'call-7'])
})

it('a working child says what its running tool does', () => {
  const working = { ...base, running: true, turns: [turn('working', [tool('bash', 'git bisect start', 'running')])] }
  const row = childRow(id, working, name)
  assert.deepStrictEqual(
    [row.status, row.line, row.startedAt, row.endedAt],
    ['working', 'Running git bisect start', 1000, null],
  )
  const reading = { ...working, turns: [turn('working', [tool('read', 'src/mailbox/list.ts', 'running')])] }
  assert.strictEqual(childRow(id, reading, name).line, 'Reading src/mailbox/list.ts')
})

it('a child that returned shows the first line of its answer and keeps it whole', () => {
  const done = { ...base, turns: [turn('done', [], '## `a41c9e2` introduced the slowdown\n\nDetails.')] }
  const row = childRow(id, done, name)
  assert.deepStrictEqual(
    [row.status, row.line, row.endedAt, row.answer],
    ['done', 'a41c9e2 introduced the slowdown', 201_000, '## `a41c9e2` introduced the slowdown\n\nDetails.'],
  )
  const failed = childRow(id, { ...base, turns: [turn('failed', [], '', 'Connection refused')] }, name)
  assert.deepStrictEqual([failed.status, failed.line, failed.answer], ['failed', 'Connection refused', ''])
  assert.strictEqual(childRow(id, { ...base, turns: [turn('aborted', [])] }, name).status, 'stopped')
})

it('a call a codemode script made sits under the script', () => {
  assert.strictEqual(topCall('call-7/2'), 'call-7')
  assert.strictEqual(topCall('call-7'), 'call-7')
})
