import { assert, it } from '@effect/vitest'
import type { UpdateRun } from '@pier/protocol'
import { formatTook, noticeTitle, stepRows } from './updates.ts'

const run: UpdateRun = {
  from: '1.8.0',
  to: '1.9.0',
  target: 'releases/1.9.0',
  steps: {
    check: { state: 'done', took: 400, progress: null },
    download: { state: 'live', took: null, progress: 0.68 },
    verify: { state: 'queued', took: null, progress: null },
    install: { state: 'queued', took: null, progress: null },
  },
  outcome: { _tag: 'Running' },
}

it('the trail times done steps, shows the download progress, and names where the update installs', () => {
  const rows = stepRows(run)
  assert.deepStrictEqual(
    rows.map((row) => [row.label, row.meta]),
    [
      ['Checked', '0.4s'],
      ['Downloading', '68%'],
      ['Verifying', ''],
      ['Installing to ', ''],
    ],
  )
  assert.strictEqual(rows[3]?.target, 'releases/1.9.0')
  assert.isNull(rows[0]?.target)
})

it('durations read as seconds, and as minutes past one', () => {
  assert.strictEqual(formatTook(6_700), '6.7s')
  assert.strictEqual(formatTook(65_000), '1m 5s')
})

it('the sidebar card says what changed', () => {
  assert.strictEqual(noticeTitle({ _tag: 'PiReady', version: '1.9.0' }), 'pi 1.9.0 is ready')
})
