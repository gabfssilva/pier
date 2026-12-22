import { Cron } from 'effect'

/** How late a cron time may still run: later than this it counts as missed. */
export const GRACE_MS = 2 * 60_000

/** How many of a gap's cron times are recorded as missed; older ones are dropped. */
export const MISSED_KEPT = 3

/** `30 7 * * *` → `Every day at 07:30`; an expression with no plain reading is returned as it is. */
export function describeCron(expression: string): string {
  const fields = expression.trim().split(/\s+/)
  if (fields.length !== 5) return expression.trim()
  const [minute = '', hour = '', day = '', month = '', weekday = ''] = fields
  const every = /^\*\/(\d+)$/
  if (day !== '*' || month !== '*') {
    return /^\d+$/.test(minute) && /^\d+$/.test(hour) && /^\d+$/.test(day) && month === '*' && weekday === '*'
      ? `Monthly on day ${day} at ${clock(hour, minute)}`
      : expression.trim()
  }
  if (minute === '*' && hour === '*' && weekday === '*') return 'Every minute'
  const minutes = every.exec(minute)
  if (minutes !== null && hour === '*' && weekday === '*') return `Every ${minutes[1]} minutes`
  if (/^\d+$/.test(minute) && hour === '*' && weekday === '*') return `Every hour at :${minute.padStart(2, '0')}`
  const hours = every.exec(hour)
  if (minute === '0' && hours !== null && weekday === '*') return `Every ${hours[1]} hours`
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return expression.trim()
  const at = clock(hour, minute)
  const days = daysOf(weekday)
  if (days === null) return expression.trim()
  if (days.length === 7) return `Every day at ${at}`
  if (days.join() === '1,2,3,4,5') return `Weekdays at ${at}`
  if (days.join() === '0,6') return `Weekends at ${at}`
  return `${listOf(days.map((index) => `${DAY_NAMES[index]}s`))} at ${at}`
}

/** The next `count` times after `from`, in Unix milliseconds. */
export function nextRuns(cron: Cron.Cron, from: number, count: number): readonly number[] {
  const times = Cron.sequence(cron, new Date(from))
  return Array.from({ length: count }, () => times.next().value?.getTime() ?? from)
}

/** The cron times after `from` and up to `to`, the latest `limit` of them, oldest first. */
export function dueBetween(cron: Cron.Cron, from: number, to: number, limit: number): readonly number[] {
  if (to <= from) return []
  // Walking back from `to` bounds the work for a frequent cron after a long gap.
  const latest = Cron.prev(cron, new Date(to + 1)).getTime()
  if (latest <= from) return []
  function walk(times: readonly number[]): readonly number[] {
    const first = times[0]
    if (first === undefined || times.length >= limit) return times
    const earlier = Cron.prev(cron, new Date(first)).getTime()
    return earlier <= from ? times : walk([earlier, ...times])
  }
  return walk([latest])
}

/** What to do about the cron times that came due since the last check. */
export type CronDecision = {
  /** The time to run now, when one is due within the grace period. */
  readonly fire: number | null
  /** Times that went by unrun, oldest first. */
  readonly missed: readonly number[]
}

export function decideCron(due: readonly number[], now: number): CronDecision {
  const onTime = due.filter((at) => now - at <= GRACE_MS)
  return { fire: onTime.at(-1) ?? null, missed: due.filter((at) => now - at > GRACE_MS) }
}

/** A span the Mac slept, in Unix milliseconds. */
export type Sleep = { readonly from: number; readonly to: number }

/**
 * Why the cron time `at` went by unrun. While the host ran, only sleep stops its clock; before it started, the last
 * sleep the system reports tells a sleeping Mac from a host that was not running.
 */
export function missedReason(at: number, hostStartedAt: number, lastSleep: Sleep | null): string {
  if (at >= hostStartedAt) return MAC_ASLEEP
  return lastSleep !== null && at >= lastSleep.from && at <= lastSleep.to ? MAC_ASLEEP : 'pier was not running'
}

export const MAC_ASLEEP = 'Mac was asleep'

/** `{ sec = 1765353000, usec = 1 } Wed Dec 10 …` as `sysctl kern.sleeptime` prints it, in Unix milliseconds. */
export function sysctlTime(output: string): number | null {
  const seconds = /sec = (\d+)/.exec(output)?.[1]
  return seconds === undefined || seconds === '0' ? null : Number(seconds) * 1000
}

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'] as const

function clock(hour: string, minute: string): string {
  return `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`
}

/** The weekdays a field names, 0 for Sunday, sorted; null for syntax this reading does not cover. */
function daysOf(field: string): readonly number[] | null {
  if (field === '*') return [0, 1, 2, 3, 4, 5, 6]
  const parts = field.split(',').map((part) => {
    const range = /^(\d)-(\d)$/.exec(part)
    if (range !== null) {
      const start = Number(range[1])
      const end = Number(range[2])
      return start <= end ? Array.from({ length: end - start + 1 }, (_, index) => start + index) : null
    }
    return /^\d$/.test(part) ? [Number(part)] : null
  })
  if (parts.some((part) => part === null)) return null
  const days = [...new Set(parts.flatMap((part) => part ?? []).map((day) => day % 7))].toSorted((a, b) => a - b)
  return days.length === 0 ? null : days
}

function listOf(items: readonly string[]): string {
  return items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`
}
