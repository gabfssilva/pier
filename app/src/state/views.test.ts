import { assert, it } from '@effect/vitest'
import type { Step, Turn, View } from '@pier/protocol'
import { answeredText, previewViews, threadViews, turnParts } from './views.ts'

function call(id: string, name: string, view: View | null, output = '', status: 'done' | 'failed' = 'done'): Step {
  return {
    _tag: 'Tool',
    id,
    name,
    summary: '',
    status,
    startedAt: null,
    durationMs: null,
    output,
    edit: null,
    script: null,
    view,
  }
}

const show = (id: string, view: View, status: 'done' | 'failed' = 'done') => call(id, 'pier_show', view, '', status)
const read = (id: string) => call(id, 'read', null)

function turn(steps: readonly Step[]): Turn {
  return {
    id: 'turn',
    entryId: null,
    prompt: 'p',
    attachments: [],
    steered: false,
    steps,
    answer: '',
    status: 'done',
    error: null,
    model: null,
    provider: null,
    startedAt: 0,
    durationMs: null,
  }
}

const steps = (n: number): View => ({
  id: 'plan',
  blocks: [{ type: 'steps', items: [{ label: `Step ${n}`, status: 'done' }] }],
})

it('a view shown again keeps the place it first had and takes the new content', () => {
  const views = threadViews([turn([show('a', steps(1)), read('r'), show('b', steps(2))])])
  assert.deepStrictEqual(views, [{ key: 'plan', first: 'a', view: steps(2) }])
})

it('a view without an id is its own view, and a failed call shows nothing', () => {
  const plain: View = { blocks: [{ type: 'text', text: 'Hi' }] }
  const views = threadViews([turn([show('a', plain), show('b', steps(1), 'failed')])])
  assert.deepStrictEqual(views, [{ key: 'a', first: 'a', view: plain }])
})

it('a turn breaks where a view first showed; later calls with its id leave no trace', () => {
  const turns = [turn([read('r1'), show('a', steps(1)), read('r2'), show('b', steps(2))])]
  const parts = turnParts(turns[0]?.steps ?? [], threadViews(turns))
  assert.deepStrictEqual(
    parts.map((part) => part._tag),
    ['Work', 'View', 'Work'],
  )
  assert.deepStrictEqual(parts[1], { _tag: 'View', id: 'a', key: 'plan', view: steps(2) })
})

it('a view meant for Preview stays out of the thread', () => {
  const preview: View = { ...steps(1), where: 'preview' }
  const turns = [turn([show('a', preview)])]
  assert.deepStrictEqual(turnParts(turns[0]?.steps ?? [], threadViews(turns)), [])
})

it('an answered question leaves a line', () => {
  const asked = call('q', 'pier_ask', null, 'The user chose: 0.9.0')
  assert.deepStrictEqual(turnParts([asked], []), [{ _tag: 'Answered', id: 'q', text: 'Chose 0.9.0' }])
  assert.strictEqual(answeredText('The user answered: Friday'), 'Answered Friday')
  assert.strictEqual(answeredText('The user skipped the question.'), 'Skipped')
  assert.isNull(answeredText('Something else'))
})

it('Preview offers the views shown there and the titled ones', () => {
  const titled = { key: 't', first: 't', view: { title: 'CI', blocks: [] } }
  const there = { key: 'p', first: 'p', view: { where: 'preview' as const, blocks: [] } }
  const inline = { key: 'i', first: 'i', view: { blocks: [] } }
  assert.deepStrictEqual(previewViews([titled, there, inline]), [titled, there])
})

it('answered approvals leave no line, so the calls around them stay in one timeline', () => {
  const allowed = (id: string): Step => ({ _tag: 'Permission', id, decision: 'once', subjects: ['ls'], at: 0 })
  const parts = turnParts([read('a'), allowed('p1'), read('b'), allowed('p2'), read('c')], [])
  assert.deepStrictEqual(
    parts.map((part) => part._tag),
    ['Work'],
  )
})
