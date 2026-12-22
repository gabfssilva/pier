import { assert, it } from 'vitest'
import { slugOf } from './Git.ts'

it('a slug keeps the leading words that fit in 40 characters and stops at the first that does not', () => {
  assert.strictEqual(
    slugOf("Use the write tool to create wt.txt with the text 'done', then stop"),
    'use-the-write-tool-to-create-wt-txt-with',
  )
  assert.strictEqual(slugOf('Fix the extraordinarilylongidentifiername bug'), 'fix-the')
})

it('a slug drops accents and punctuation', () => {
  assert.strictEqual(slugOf('Atualização do índice: já!'), 'atualizacao-do-indice-ja')
})

it('a first word longer than the limit is cut, and text without words becomes "thread"', () => {
  assert.strictEqual(slugOf('a'.repeat(50)), 'a'.repeat(40))
  assert.strictEqual(slugOf('!!!'), 'thread')
})
