import { assert, it } from 'vitest'
import { findByLabel, outline, parseAxe } from './device.ts'

// The shape of `axe describe-ui --minimal-keys`: a tree whose frames are in points.
const axe = JSON.stringify([
  {
    AXLabel: ' ',
    AXValue: null,
    type: 'Application',
    role_description: 'application',
    frame: { x: 0, y: 0, width: 402, height: 874 },
    children: [
      { AXLabel: 'Mailbox', AXValue: null, type: 'Heading', frame: { x: 16, y: 96, width: 200, height: 41 } },
      {
        AXLabel: null,
        AXValue: 'grad',
        type: 'TextField',
        frame: { x: 16, y: 150, width: 370, height: 36 },
        children: [],
      },
      {
        AXLabel: 'Load more rows below',
        type: null,
        role_description: 'group',
        frame: { x: 0, y: 560, width: 402, height: 120 },
        children: [
          { AXLabel: 'Load more', type: 'Button', frame: { x: 140, y: 600, width: 122, height: 34 } },
          { AXLabel: 'Archive', type: 'Button', frame: { x: 0, y: 0, width: 0, height: 0 } },
        ],
      },
    ],
  },
])

it('the AXe tree becomes labelled boxes in points, and the outline gives the model the point to tap', () => {
  const elements = parseAxe(axe)
  assert.deepStrictEqual(elements[2], {
    kind: 'TextField',
    label: '',
    value: 'grad',
    x: 16,
    y: 150,
    width: 370,
    height: 36,
  })
  assert.strictEqual(
    outline('iPhone 17 Pro', { width: 402, height: 874 }, elements),
    [
      'iPhone 17 Pro, 402x874 points. Tap an element at the point before it.',
      '[116,117] Heading "Mailbox"',
      '[201,168] TextField "" value="grad"',
      '[201,620] group "Load more rows below"',
      '[201,617] Button "Load more"',
    ].join('\n'),
  )
  assert.isNull(findByLabel(elements, 'Archive'))
  assert.deepStrictEqual(parseAxe('not json'), [])
})

it('a label search ignores case and takes the smallest element that matches', () => {
  const elements = parseAxe(axe)
  assert.strictEqual(findByLabel(elements, 'load MORE')?.kind, 'Button')
  assert.strictEqual(findByLabel(elements, 'grad')?.kind, 'TextField')
  assert.isNull(findByLabel(elements, 'Settings'))
})
