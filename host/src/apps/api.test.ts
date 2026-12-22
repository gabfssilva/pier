import { assert, it } from '@effect/vitest'
import type { Step, Turn, View } from '@pier/protocol'
import { latestView } from './api.ts'

function show(id: string, view: View | null, status: 'done' | 'failed' = 'done'): Step {
  return {
    _tag: 'Tool',
    id,
    name: 'pier_show',
    summary: '',
    status,
    startedAt: null,
    durationMs: null,
    output: '',
    edit: null,
    script: null,
    view,
  }
}

function turn(steps: readonly Step[]): Turn {
  return {
    id: 'turn',
    entryId: null,
    prompt: '',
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

const bars = (value: number): View => ({
  id: 'ci',
  title: 'CI time by job',
  blocks: [{ type: 'bars', items: [{ label: 'build', value }] }],
})

it('an app reads the view as pi last showed it with that id', () => {
  const turns = [turn([show('a', bars(1))]), turn([show('b', bars(2))])]
  assert.deepStrictEqual(latestView(turns, 'ci'), bars(2))
})

it('a view without an id goes by its call', () => {
  const view: View = { blocks: [{ type: 'text', text: 'Hi' }] }
  assert.deepStrictEqual(latestView([turn([show('call-1', view)])], 'call-1'), view)
})

it('a failed call shows nothing, and an unknown id is null', () => {
  assert.deepStrictEqual(latestView([turn([show('a', bars(1)), show('b', bars(9), 'failed')])], 'ci'), bars(1))
  assert.isNull(latestView([turn([show('a', bars(1))])], 'other'))
})
