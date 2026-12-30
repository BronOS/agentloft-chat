// Google's times, compared to the last digit. A read time one microsecond before a message leaves that message unread, and a `Date`
// has milliseconds alone, where the two would be one time: https://developers.google.com/workspace/chat/update-space-read-state. So
// a time is a count of nanoseconds here, and is written back with all its digits.

const RFC3339 = /^(\d{4}-\d\d-\d\d)[Tt ](\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?([Zz]|[+-]\d\d:\d\d)$/

/** Nanoseconds since 1970 as a BigInt, or null for what is no time. */
export function nanos(time) {
  const [, day, clock, part = '', zone] = (typeof time === 'string' && RFC3339.exec(time)) || []
  if (!day) return null
  const ms = Date.parse(`${day}T${clock}${zone.toUpperCase()}`)
  return Number.isNaN(ms) ? null : BigInt(ms) * 1_000_000n + BigInt(part.padEnd(9, '0'))
}

/** A time as this plugin keeps and sends it, in UTC, or null. */
export function stamp(time) {
  const n = typeof time === 'bigint' ? time : nanos(time)
  if (n === null || n < 0n) return null
  const at = new Date(Number(n / 1_000_000_000n) * 1000)
  if (Number.isNaN(at.getTime())) return null
  const part = String(n % 1_000_000_000n).padStart(9, '0')
  return `${at.toISOString().slice(0, 19)}.${part.endsWith('000') ? part.slice(0, 6) : part}Z`
}

/** Whether `a` is later than `b`. Everything is later than no time; no time is later than nothing. */
export function after(a, b) {
  const x = nanos(a)
  const y = nanos(b)
  return x !== null && (y === null || x > y)
}
export const newest = (...times) => times.reduce((a, b) => (after(b, a) ? b : a), null)
export const byTime = (a, b) => (after(a, b) ? 1 : after(b, a) ? -1 : 0)
/** The latest time at which the message of `time` is still unread. */
export const justBefore = (time) => stamp((nanos(time) ?? 0n) - 1_000n)
export const ms = (time) => Number((nanos(time) ?? 0n) / 1_000_000n)
/** For the feed: milliseconds. */
export const iso = (time) => new Date(ms(time)).toISOString()
