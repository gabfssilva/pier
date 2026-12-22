import { assert, it } from '@effect/vitest'
import {
  formatAge,
  formatBytes,
  formatCost,
  formatDuration,
  formatPrice,
  formatTokens,
  formatUpcoming,
} from './format.ts'

it('durations under ten seconds keep one decimal, drop a zero one, and never read as zero', () => {
  assert.strictEqual(formatDuration(2140), '2.1s')
  assert.strictEqual(formatDuration(9000), '9s')
  assert.strictEqual(formatDuration(12), '0.1s')
})

it('durations under a minute are whole seconds', () => {
  assert.strictEqual(formatDuration(9400), '9.4s')
  assert.strictEqual(formatDuration(41_200), '41s')
})

it('durations under an hour pad the seconds after the minutes', () => {
  assert.strictEqual(formatDuration(542_000), '9m 02s')
  assert.strictEqual(formatDuration(134_000), '2m 14s')
})

it('durations of an hour or more show hours and padded minutes', () => {
  assert.strictEqual(formatDuration(3_900_000), '1h 05m')
})

it('token counts use k and M with at most one decimal', () => {
  assert.strictEqual(formatTokens(812), '812')
  assert.strictEqual(formatTokens(41_234), '41.2k')
  assert.strictEqual(formatTokens(200_000), '200k')
  assert.strictEqual(formatTokens(1_000_000), '1M')
})

it('prices drop the cents only when there are none', () => {
  assert.strictEqual(formatPrice(3), '$3')
  assert.strictEqual(formatPrice(0.3), '$0.30')
})

it('sizes use B, kB and MB', () => {
  assert.strictEqual(formatBytes(812), '812 B')
  assert.strictEqual(formatBytes(1200), '1.2 kB')
  assert.strictEqual(formatBytes(3_400_000), '3.4 MB')
})

it('a cost below a cent keeps three decimals, and none at all reads $0', () => {
  assert.strictEqual(formatCost(0), '$0')
  assert.strictEqual(formatCost(0.004), '$0.004')
  assert.strictEqual(formatCost(1.5), '$1.50')
})

it('ages read now, then minutes, hours and days', () => {
  const now = 10 * 24 * 3_600_000
  assert.strictEqual(formatAge(now - 30_000, now), 'now')
  assert.strictEqual(formatAge(now - 12 * 60_000, now), '12m')
  assert.strictEqual(formatAge(now - 5 * 3_600_000, now), '5h')
  assert.strictEqual(formatAge(now - 3 * 24 * 3_600_000, now), '3d')
})

it('a moment ahead is a time today, a weekday and time this week, a date after that', () => {
  const now = new Date(2026, 11, 8, 10, 0).getTime()
  assert.strictEqual(formatUpcoming(new Date(2026, 11, 8, 14, 2).getTime(), now), '14:02')
  assert.strictEqual(formatUpcoming(new Date(2026, 11, 14, 9, 0).getTime(), now), 'Mon 09:00')
  assert.strictEqual(formatUpcoming(new Date(2026, 11, 20, 9, 0).getTime(), now), 'Dec 20')
})
