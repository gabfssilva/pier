import { Result } from 'effect'
import { assert, it } from 'vitest'
import { decodeTriggersFile, triggersOf } from './definitions.ts'

const file = (triggers: readonly unknown[]) => {
  const decoded = decodeTriggersFile(JSON.stringify({ triggers }))
  if (Result.isFailure(decoded)) throw new Error(decoded.failure.message)
  return decoded.success
}

it('triggers start a prompt or a workflow of their project, with the defaults the tab can change', () => {
  const { triggers, problems } = triggersOf(
    '/p',
    file([
      { name: 'Daily brief', on: { cron: '30 7 * * *' }, prompt: 'Brief me', budget: { turns: 15, minutes: 10 } },
      { name: 'Review command', on: { command: '/review' }, workflow: 'review-changes' },
    ]),
    new Set(['review-changes']),
    'America/Sao_Paulo',
  )
  assert.deepStrictEqual(problems, [])
  assert.deepStrictEqual(
    triggers.map((trigger) => [
      trigger.id,
      trigger.source._tag,
      trigger.action._tag,
      trigger.missedRuns,
      trigger.loopGuard,
    ]),
    [
      ['/p#Daily brief', 'Cron', 'Prompt', 'skip', true],
      ['/p#Review command', 'Command', 'Workflow', 'skip', true],
    ],
  )
  assert.deepStrictEqual(triggers[0]?.budget, { minutes: 10, tokens: null, turns: 15 })
  const command = triggers[1]?.source
  assert.strictEqual(command?._tag === 'Command' ? command.name : null, 'review')
})

it('a trigger pier cannot run is reported instead', () => {
  const { triggers, problems } = triggersOf(
    '/p',
    file([
      { name: 'Bad cron', on: { cron: '99 * * * *' }, prompt: 'x' },
      { name: 'Missing', on: { git: 'push' }, workflow: 'gone' },
      { name: 'Both', on: { event: 'settled' }, prompt: 'x', workflow: 'gone' },
      { name: 'Twice', on: { file: '*.md' }, prompt: 'x' },
      { name: 'Twice', on: { file: '*.md' }, prompt: 'y' },
    ]),
    new Set(),
    'UTC',
  )
  assert.deepStrictEqual(
    triggers.map((trigger) => trigger.name),
    ['Twice'],
  )
  assert.strictEqual(problems.length, 4)
  assert.ok(problems.every((problem) => problem.file === '/p/.pi/triggers.json'))
})
