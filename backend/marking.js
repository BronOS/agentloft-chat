// Mark read and Mark unread, with what Google has for it: one read time for all top-level messages of a space, and one for each thread's
// replies. A mark must never reach further than the person saw, and must not change another conversation. So:
//
// - A reply is marked by its thread's read time, which is about nothing else.
// - The first message of a thread is marked by the space's, which is moved only as far as nothing else changes that way: over threads
//   that are marked read too. When another one stands in between, Google is not told, and the mark is kept here (`conv.mark`, which the
//   opened conversation says).
// - A kept mark is over as soon as something new comes, when Google says the same, and when the person moved that read time back (or, for
//   unread, forward) somewhere else: that is the later word.

import { isUnread, markOf, unreadIn } from './model.js'
import { after, byTime, justBefore } from './stamp.js'

/** Whether all top-level messages after the space's read time are known. */
const isWhole = (space) => !space.from || !after(space.from, space.read)

/** Whether moving the space's read time to `time` leaves the messages of every conversation but `id` as they are, but for those marked so here. */
const harmless = (space, id, time) => {
  const there = { ...space, read: time }
  const read = after(time, space.read)
  // Back over messages that are not known here.
  if (!read && after(space.from, time)) return false
  return [...space.convs.values()].every((c) => {
    if (c.id === id || markOf(c) === read) return true
    const [was, is] = [unreadIn(space, c), unreadIn(there, c)]
    // Only the newest mention in a thread is known. There may be earlier ones on the way, but in a thread that began after it.
    if (was.reply && !c.r && !after(c.top, read ? time : space.read)) return false
    return was.start === is.start && was.reply === is.reply
  })
}

/** How far the space's read time may go, so that `conv` is read: null when it may not. */
function reach(space, conv) {
  if (!isWhole(space)) return null
  const tops = [...space.convs.values()].filter((c) => c.top && !after(conv.top, c.top)).map((c) => c.top)
  let to = null
  for (const t of tops.sort(byTime)) {
    if (!harmless(space, conv.id, t)) break
    to = t
  }
  return to
}

/**
 * What to tell Google for a mark: { space?, thread? }, each a read time; nothing where it has it so already, or cannot have it.
 * @param {string} to the newest message the person saw in it
 */
export function planOf(space, conv, read, to) {
  const whole = conv.id === space.id
  if (read) {
    const { start, reply } = unreadIn(space, conv, to)
    if (whole) return start ? { space: to } : {}
    const as = start ? reach(space, conv) : null
    return { ...(reply ? { thread: to } : {}), ...(as ? { space: as } : {}) }
  }
  if (isUnread(space, conv)) return {}
  const before = justBefore(conv.last.at)
  if (whole) return { space: before }
  if (conv.last.reply) return { thread: before }
  return harmless(space, conv.id, before) ? { space: before } : {}
}

/** After Google was told: whether it has it so, or the mark is kept here. */
export function settle(space, conv, read, to) {
  delete conv.mark
  if (isUnread(space, conv, read ? to : null) !== read) return
  const upTo = read ? to : conv.last.at
  // Something newer is there: it is unread, whatever was marked.
  if (after(conv.last.at, upTo)) return
  conv.mark = { read, to: upTo, s: space.read, r: conv.r ?? '' }
}

/** After a look: which marks are over. */
export function review(space) {
  for (const conv of space.convs.values()) {
    const { mark } = conv
    if (!mark) continue
    const [s, r] = [space.read, conv.r ?? '']
    const moved = mark.read ? after(mark.s, s) || after(mark.r, r) : after(s, mark.s) || after(r, mark.r)
    if (moved || after(conv.last.at, mark.to) || isUnread(space, conv) !== mark.read) delete conv.mark
  }
}

/** The space's read time is another by a mark made here: no later word of the person's. */
export function moved(space, read) {
  space.read = read
  for (const { mark } of space.convs.values()) if (mark) mark.s = read
}
