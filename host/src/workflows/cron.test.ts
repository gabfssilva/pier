import { Cron } from 'effect'
import { assert, it } from 'vitest'
import { decideCron, describeCron, dueBetween, MAC_ASLEEP, missedReason, nextRuns, sysctlTime } from './cron.ts'

const zone = 'America/Sao_Paulo'
const at = (iso: string) => new Date(iso).getTime()

it('common cron expressions read as plain schedules, and others stay as written', () => {
  assert.deepStrictEqual(
    [
      '30 7 * * *',
      '0 9 * * 1',
      '0 21 * * 0',
      '0 9 * * 1-5',
      '0 10 * * 6,0',
      '0 8 * * 1,4',
      '*/15 * * * *',
      '5 * * * *',
    ].map(describeCron),
    [
      'Every day at 07:30',
      'Mondays at 09:00',
      'Sundays at 21:00',
      'Weekdays at 09:00',
      'Weekends at 10:00',
      'Mondays and Thursdays at 08:00',
      'Every 15 minutes',
      'Every hour at :05',
    ],
  )
  assert.strictEqual(describeCron('0 9 1-7 * 1'), '0 9 1-7 * 1')
})

it('the next runs follow the cron in its time zone', () => {
  const cron = Cron.parseUnsafe('30 7 * * *', zone)
  assert.deepStrictEqual(nextRuns(cron, at('2026-12-07T12:00:00-03:00'), 3), [
    at('2026-12-08T07:30:00-03:00'),
    at('2026-12-09T07:30:00-03:00'),
    at('2026-12-10T07:30:00-03:00'),
  ])
})

it('only the latest due times of a long gap are kept, oldest first', () => {
  const cron = Cron.parseUnsafe('30 7 * * *', zone)
  const due = dueBetween(cron, at('2026-12-01T08:00:00-03:00'), at('2026-12-10T09:00:00-03:00'), 3)
  assert.deepStrictEqual(due, [
    at('2026-12-08T07:30:00-03:00'),
    at('2026-12-09T07:30:00-03:00'),
    at('2026-12-10T07:30:00-03:00'),
  ])
  assert.deepStrictEqual(dueBetween(cron, at('2026-12-10T07:30:00-03:00'), at('2026-12-10T09:00:00-03:00'), 3), [])
})

it('a time due within the grace period runs and older ones are missed', () => {
  const now = at('2026-12-10T07:31:00-03:00')
  const yesterday = at('2026-12-09T07:30:00-03:00')
  const today = at('2026-12-10T07:30:00-03:00')
  const due = [yesterday, today]
  assert.deepStrictEqual(decideCron(due, now), { fire: today, missed: [yesterday] })
  assert.deepStrictEqual(decideCron(due, at('2026-12-10T09:00:00-03:00')), { fire: null, missed: due })
})

it('a time missed while the host ran was sleep, and one before it started uses the last sleep', () => {
  const started = at('2026-12-10T08:00:00-03:00')
  const sleep = { from: at('2026-12-09T23:00:00-03:00'), to: at('2026-12-10T07:55:00-03:00') }
  assert.strictEqual(missedReason(at('2026-12-10T09:00:00-03:00'), started, null), MAC_ASLEEP)
  assert.strictEqual(missedReason(at('2026-12-10T07:30:00-03:00'), started, sleep), MAC_ASLEEP)
  assert.strictEqual(missedReason(at('2026-12-09T07:30:00-03:00'), started, sleep), 'pier was not running')
})

it('sysctl times are read in milliseconds', () => {
  assert.strictEqual(sysctlTime('{ sec = 1765353000, usec = 52 } Wed Dec 10 07:50:00 2025'), 1765353000000)
  assert.strictEqual(sysctlTime('{ sec = 0, usec = 0 }'), null)
})
