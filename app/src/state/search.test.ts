import { assert, it } from '@effect/vitest'
import { ThreadId, WorkflowId } from '@pier/protocol'
import { Schema } from 'effect'
import { type CommandContext, commandLabel, commandsFor, highlight, moveSelection, snoozeChoices } from './search.ts'

const thread = Schema.decodeUnknownSync(ThreadId)('t1')
const workflow = Schema.decodeUnknownSync(WorkflowId)('/g/.pi/workflows/review-changes.ts')

const context: CommandContext = {
  projects: [
    { path: '/imputify', name: 'imputify' },
    { path: '/gradientmail', name: 'gradientmail' },
  ],
  thread: { id: thread, project: '/gradientmail', settled: false },
  workflows: [{ id: workflow, name: 'review-changes' }],
}

it('lists the board’s commands for the thread in view, New thread in its project first', () => {
  assert.deepStrictEqual(commandsFor(context, '').map(commandLabel), [
    'New thread in gradientmail',
    'Run workflow review-changes',
    'Open Preview',
    'Snooze this thread',
    'Settle this thread',
  ])
})

it('keeps the commands a query matches, and all of them when it matches none', () => {
  assert.deepStrictEqual(commandsFor(context, 'snooze').map(commandLabel), ['Snooze this thread'])
  assert.deepStrictEqual(commandsFor(context, 'imputify').map(commandLabel), ['New thread in imputify'])
  assert.deepStrictEqual(commandsFor(context, 'preview').map(commandLabel), ['Open Preview'])
  assert.strictEqual(commandsFor(context, 'mailbox').length, 5)
})

it('has no thread commands without a thread, and no Settle for a settled one', () => {
  assert.deepStrictEqual(commandsFor({ ...context, thread: null }, '').map(commandLabel), [
    'New thread in imputify',
    'Run workflow review-changes',
  ])
  assert.notInclude(
    commandsFor({ ...context, thread: { id: thread, project: '/gradientmail', settled: true } }, '').map(commandLabel),
    'Settle this thread',
  )
})

it('marks one place per word of the query, at the start of a title word when it can', () => {
  assert.deepStrictEqual(highlight('Mailbox listing with prefix', 'mailbox'), [
    { text: 'Mailbox', match: true },
    { text: ' listing with prefix', match: false },
  ])
  assert.deepStrictEqual(highlight('Run any', 'n'), [
    { text: 'Ru', match: false },
    { text: 'n', match: true },
    { text: ' any', match: false },
  ])
  assert.deepStrictEqual(highlight('Find a new note', 'n'), [
    { text: 'Find a ', match: false },
    { text: 'n', match: true },
    { text: 'ew note', match: false },
  ])
  assert.deepStrictEqual(highlight('a b', 'z'), [{ text: 'a b', match: false }])
  assert.deepStrictEqual(highlight('', 'z'), [])
})

it('wraps the selection at both ends', () => {
  assert.strictEqual(moveSelection(0, 3, -1), 2)
  assert.strictEqual(moveSelection(2, 3, 1), 0)
  assert.strictEqual(moveSelection(0, 0, 1), -1)
})

it('snoozes for three hours, until tomorrow at nine, or until Monday at nine', () => {
  const wednesday = new Date(2026, 11, 9, 14, 0)
  const [hours, tomorrow, week] = snoozeChoices(thread, wednesday).map((choice) =>
    choice._tag === 'SnoozeUntil' ? new Date(choice.at) : null,
  )
  assert.deepStrictEqual(hours, new Date(2026, 11, 9, 17, 0))
  assert.deepStrictEqual(tomorrow, new Date(2026, 11, 10, 9, 0))
  assert.deepStrictEqual(week, new Date(2026, 11, 14, 9, 0))
})
