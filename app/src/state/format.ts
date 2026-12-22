/** A duration as the DS writes it: `0.4s`, `2.1s`, `9s`, `41s`, `9m 02s`, `1h 05m`. */
export function formatDuration(ms: number): string {
  const seconds = ms / 1000
  if (seconds < 10) return `${Math.max(0.1, Math.round(seconds * 10) / 10)}s`
  const whole = Math.round(seconds)
  if (whole < 60) return `${whole}s`
  if (whole < 3600) return `${Math.floor(whole / 60)}m ${pad(whole % 60)}s`
  return `${Math.floor(whole / 3600)}h ${pad(Math.floor((whole % 3600) / 60))}m`
}

/** A token count: `812`, `41.2k`, `200k`, `1M`. */
export function formatTokens(count: number): string {
  if (count < 1000) return `${count}`
  if (count < 1_000_000) return `${trim(count / 1000)}k`
  return `${trim(count / 1_000_000)}M`
}

/** US dollars per million tokens: `$3`, `$0.30`, `$15`. */
export function formatPrice(dollars: number): string {
  return Number.isInteger(dollars) ? `$${dollars}` : `$${dollars.toFixed(2)}`
}

function pad(value: number): string {
  return `${value}`.padStart(2, '0')
}

function trim(value: number): string {
  return value >= 100 ? `${Math.round(value)}` : `${Math.round(value * 10) / 10}`
}

/** A size in bytes: `812 B`, `1.2 kB`, `3.4 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`
  if (bytes < 1_000_000) return `${trim(bytes / 1000)} kB`
  return `${trim(bytes / 1_000_000)} MB`
}

/** Money in US dollars with cents: `$0.04`, `$0`. */
export function formatCost(dollars: number): string {
  return dollars === 0 ? '$0' : `$${dollars < 0.01 ? dollars.toFixed(3) : dollars.toFixed(2)}`
}

/** A clock time, `14:02`. */
export function formatTime(at: number): string {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** How long ago, for lists of threads: `now`, `12m`, `5h`, `3d`. */
export function formatAge(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** A moment ahead, such as when a snoozed thread comes back: `14:02` today, `Mon 09:00` within a week, `Dec 12` later. */
export function formatUpcoming(at: number, now: number): string {
  const date = new Date(at)
  const today = new Date(now)
  if (date.toDateString() === today.toDateString()) return formatTime(at)
  if (at - now < 7 * 24 * 60 * 60_000)
    return `${date.toLocaleDateString('en-US', { weekday: 'short' })} ${formatTime(at)}`
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric' })
}
