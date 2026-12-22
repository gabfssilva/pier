import { createHmac } from 'node:crypto'
import { assert, it } from 'vitest'
import { forwardedHeaders, parseRefs, promptFor, promptOverBudget, remoteRefsMoved, signatureValid } from './events.ts'

it('the remote-tracking refs that moved or appeared are the candidates for a push', () => {
  const before = parseRefs('refs/remotes/origin/fix 00\nrefs/remotes/origin/main m1\nrefs/remotes/origin/HEAD m1\n')
  const after = parseRefs(
    'refs/remotes/origin/fix a1\nrefs/remotes/origin/main m1\nrefs/remotes/origin/HEAD m2\nrefs/remotes/up/new/branch n1',
  )
  assert.deepStrictEqual(remoteRefsMoved(before, after), [
    { ref: 'refs/remotes/origin/fix', branch: 'fix', remote: 'origin', sha: 'a1' },
    { ref: 'refs/remotes/up/new/branch', branch: 'new/branch', remote: 'up', sha: 'n1' },
  ])
})

it('a webhook signature is checked when present', () => {
  const body = new TextEncoder().encode('{"ok":true}')
  const header = `sha256=${createHmac('sha256', 's3cret').update(body).digest('hex')}`
  assert.strictEqual(signatureValid('s3cret', body, header), true)
  assert.strictEqual(signatureValid('other', body, header), false)
  assert.strictEqual(signatureValid('s3cret', body, undefined), null)
  assert.deepStrictEqual(forwardedHeaders({ authorization: 'x', 'x-github-event': 'push', cookie: undefined }), {
    'x-github-event': 'push',
  })
})

it('a prompt carries what its event says', () => {
  assert.strictEqual(
    promptFor('Review it', { _tag: 'File', path: 'results/a.parquet' }),
    'Review it\n\nChanged file: results/a.parquet',
  )
  assert.strictEqual(promptFor('Brief', { _tag: 'Cron', scheduledAt: 0 }), 'Brief')
  assert.match(promptFor('Triage', { _tag: 'Webhook', name: 'ci', body: { id: 1 }, headers: {} }), /"id": 1/)
})

it('a prompt run stops before the turn past its budget, or at its tokens', () => {
  const budget = { turns: 2, tokens: 1000 }
  assert.strictEqual(promptOverBudget(budget, ['toolUse'], 10), null)
  assert.strictEqual(promptOverBudget(budget, ['toolUse', 'stop'], 10), null)
  assert.strictEqual(promptOverBudget(budget, ['toolUse', 'toolUse'], 10), '2 turns')
  assert.strictEqual(promptOverBudget(budget, ['toolUse'], 1000), '1,000 tokens')
})
