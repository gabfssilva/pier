import type { Turn } from '@pier/protocol'
import { assert, it } from 'vitest'
import { contentMatch, excerptOf, segmentsOf, termsOf, titleRank } from './match.ts'

function turn(prompt: string, answer: string, summaries: readonly string[] = []): Turn {
  return {
    id: prompt,
    entryId: null,
    prompt,
    attachments: [],
    steered: false,
    steps: summaries.map((summary, index) => ({
      _tag: 'Tool',
      id: `${prompt}${index}`,
      name: 'read',
      summary,
      status: 'done',
      startedAt: null,
      durationMs: null,
      output: '',
      edit: null,
      script: null,
      view: null,
    })),
    answer,
    status: 'done',
    error: null,
    model: null,
    provider: null,
    startedAt: 0,
    durationMs: null,
  }
}

it('a title that starts with the query ranks above one where a word does, and both above a loose match', () => {
  const terms = termsOf('Mail')
  assert.strictEqual(titleRank('Mailbox listing with prefix', terms), 0)
  assert.strictEqual(titleRank('Fix the mailbox spec', terms), 1)
  assert.strictEqual(titleRank('Gmail import', terms), 2)
  assert.strictEqual(titleRank('Why CI got slower', terms), null)
})

it('every word of the query must be in the title, in any order', () => {
  assert.strictEqual(titleRank('Mailbox listing with prefix', termsOf('prefix mailbox')), 1)
  assert.strictEqual(titleRank('Mailbox listing', termsOf('mailbox cursor')), null)
})

it('messages are searched newest first, and a call argument comes back as code', () => {
  const segments = segmentsOf([
    turn('look at the mailbox', 'old answer'),
    turn('run the e2e', 'Done.', ['tests/e2e/mailbox.spec.ts']),
  ])
  assert.deepStrictEqual(contentMatch(segments, termsOf('mailbox')), {
    _tag: 'Content',
    excerpt: 'tests/e2e/mailbox.spec.ts',
    code: true,
  })
  assert.strictEqual(contentMatch(segments, termsOf('nothing here')), null)
})

it('an excerpt keeps one line around the match and marks where it was cut', () => {
  const text = `first line\n${'word '.repeat(12)}the mailbox lists the whole bucket before it filters by the prefix of the round and more`
  const excerpt = excerptOf(text, text.indexOf('mailbox'))
  assert.isTrue(excerpt.startsWith('…'))
  assert.isTrue(excerpt.endsWith('…'))
  assert.include(excerpt, 'the mailbox lists the whole bucket')
  assert.notInclude(excerpt, 'first line')
  assert.strictEqual(excerptOf('short mailbox', 6), 'short mailbox')
})
