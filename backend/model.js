// From Google's spaces and messages to conversations, and to the feed's items. What is kept of a conversation is what its item shows
// and what tells whether it is read; no other text. All of it was written by strangers: whatever is missing, broken or huge costs
// that message alone.
//
// What a conversation is. Google has one read time for a space, which is for its top-level messages, and one for each thread, which
// is for the replies in it (https://developers.google.com/workspace/chat/update-space-read-state). So an item has to be something that
// can be read by itself: in a space with threads each thread is one. A direct message and a group chat are one conversation, although
// Google says that they have threads too: people talk in them in one line.
//
// What is unread, by Google's two times:
// - in one line: a message of somebody else after the space's read time;
// - the first message of a thread: after the space's read time;
// - a reply: after the thread's read time, when the person follows it. In one they do not follow (Google then says 1970) only a reply
//   that names them, or everybody, after the space's.
// The person's own messages are never news.
//
// Shapes: https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces and …/spaces.messages

import { cardsOf } from './cards.js'
import { clean, cut } from './clean.js'
import { treeOf } from './format.js'
import { ALL, isMessage, isSpace, isThread, isUser, partOf } from './ids.js'
import { textOf } from './saying.js'
import { after, iso, nanos, newest, stamp } from './stamp.js'

/** In UTF-16 units: docs/plugins/inbox-feed.md. */
export const MAX = { title: 300, preview: 400, name: 120, address: 254, place: 120, text: 200 }
/** Of a message's text, for a title and a preview. */
const LONGEST = 4_000

const DELETED = 'Message deleted'
/** Of a thread whose first message is not there. */
export const NO_START = { first: '', top: '', title: '' }

/** A space as it is kept, without its conversations; null for what is none. */
export function spaceFrom(s) {
  if (!isSpace(s?.name)) return null
  const kind = { DIRECT_MESSAGE: 'dm', GROUP_CHAT: 'group' }[s.spaceType] ?? 'space'
  return {
    id: s.name,
    kind,
    threaded: kind === 'space' && s.spaceThreadingState === 'THREADED_MESSAGES',
    name: clean(s.displayName, MAX.place),
    uri: uriOf(s.spaceUri),
    active: stamp(s.lastActiveTime) ?? '',
  }
}

/** Google's own address of a space. Nothing but Google Chat is opened from it, whatever an answer says. */
export function uriOf(value) {
  try {
    const u = new URL(value)
    const chat = u.host === 'chat.google.com' || (u.host === 'mail.google.com' && /^\/(mail|chat)\//.test(u.pathname))
    return u.protocol === 'https:' && chat && !u.username && !u.password && u.href.length <= 500 ? u.href : ''
  } catch {
    return ''
  }
}

const object = (v) => (typeof v === 'object' && v !== null ? v : {})
export const listOf = (v) => (Array.isArray(v) ? v : [])
const ADDRESS = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/

/** Who is mentioned: their names by id, '' where Google gives none; everybody is ALL. */
export function mentionsOf(message) {
  const out = new Map()
  for (const a of listOf(message.annotations).slice(0, 500)) {
    if (a?.type !== 'USER_MENTION') continue
    const user = object(object(a.userMention).user)
    if (!user.name || user.name === ALL) out.set(ALL, '')
    else if (isUser(user.name)) out.set(user.name, clean(user.displayName, MAX.name))
  }
  return out
}

/** The parts of a message both the list and the page need; null for what is none. */
export function messageFrom(m) {
  const at = stamp(m?.createTime)
  if (!isMessage(m?.name) || !at) return null
  const sender = object(m.sender)
  const thread = isThread(m.thread?.name) ? m.thread.name : ''
  const root = thread.split('/').at(-1)
  const address = typeof sender.email === 'string' && sender.email.length <= MAX.address && ADDRESS.test(sender.email) ? sender.email.toLowerCase() : ''
  return {
    part: partOf(m.name),
    at,
    thread,
    // The first message of a thread has the thread's id twice, where Google does not say it.
    reply: typeof m.threadReply === 'boolean' ? m.threadReply : thread !== '' && partOf(m.name) !== `${root}.${root}`,
    user: isUser(sender.name) ? sender.name : '',
    bot: sender.type === 'BOT',
    who: clean(sender.displayName, MAX.name),
    address,
    deleted: Boolean(m.deleteTime || m.deletionMetadata),
    mentions: mentionsOf(m),
    raw: m,
  }
}

/** What a message says, in one line: its text, or its cards, or what is attached. `first`: of its text only the first line. */
export function lineOf(message, nameOf, max, first = false) {
  if (message.deleted) return DELETED
  const { raw } = message
  const text = typeof raw.formattedText === 'string' && raw.formattedText.trim() ? raw.formattedText : raw.text
  const named = (id) => message.mentions.get(id) || nameOf(id)
  if (typeof text === 'string' && text.trim()) {
    const words = textOf(treeOf(text.slice(0, LONGEST), named), true)
    const line = clean(first ? words.split('\n')[0] : words, max)
    if (line) return line
  }
  const cards = clean(textOf(cardsOf(raw).slice(0, 3), true), max)
  if (cards) return cards
  const files = listOf(raw.attachment).map((a) => clean(a?.contentName, 100)).filter(Boolean)
  if (files.length) return cut(files.slice(0, 5).join(', '), max)
  if (listOf(raw.attachedGifs).length) return 'A GIF'
  return clean(raw.fallbackText, max) || 'A message without text'
}

/** The conversation a message belongs to. */
export const keyOf = (space, message) => (space.threaded && message.thread ? message.thread : space.id)

/**
 * The conversations of a space from its newest messages, over what was known of them: a Map by id. Of each:
 * - `last`: the newest message of somebody else: { part, at, user, bot, who, address, text, reply }; one without any is left out;
 * - `first`: when a thread's first message came; '' for one that was deleted, or that nobody gives; missing when nobody knows yet, for it is
 *   not among these; `top`: the same when somebody else wrote it, else '';
 * - `reply`, `asks`, `named`: when the newest reply came, the newest that names the person or everybody, and the newest that
 *   names the person, in it all;
 * - `title`: the first line of a thread's first message; `r`: the thread's read time, as Google said last, `null` for one the person
 *   does not follow.
 * @param {object} space with `convs` as they were @param {any[]} raws @param {{ me: string, from: string, nameOf: (id: string) => string }} o
 *   `from`: these are all messages since then, so what was known from after it and is not here is gone
 */
export function conversationsOf(space, raws, { me, from, nameOf }) {
  const groups = new Map()
  const seen = new Set()
  for (const m of raws.map(messageFrom).filter(Boolean).sort((a, b) => (after(a.at, b.at) ? 1 : after(b.at, a.at) ? -1 : 0))) {
    if (m.deleted || seen.has(m.part)) continue
    seen.add(m.part)
    const key = keyOf(space, m)
    groups.set(key, [...(groups.get(key) ?? []), m])
  }
  const out = new Map()
  /** What was known, when it is from before these messages. */
  const older = (at) => (at && !after(at, from) && at !== from ? at : '')
  for (const id of new Set([...space.convs.keys(), ...groups.keys()])) {
    const had = space.convs.get(id)
    const all = groups.get(id) ?? []
    const others = all.filter((m) => m.user !== me)
    const lead = others.at(-1)
    const was = older(had?.last.at) ? had.last : null
    if (!lead && !was) continue
    const last =
      !lead || (was && after(was.at, lead.at))
        ? was
        : { part: lead.part, at: lead.at, user: lead.user, bot: lead.bot, who: lead.who, address: lead.address, text: lineOf(lead, nameOf, MAX.preview), reply: lead.reply }
    const thread = id !== space.id
    const latest = (found, was) => newest(found.at(-1)?.at, older(was)) ?? ''
    const names = (m) => m.mentions.has(me)
    const conv = {
      id,
      last,
      reply: latest(others.filter((m) => m.reply), had?.reply),
      asks: latest(others.filter((m) => names(m) || m.mentions.has(ALL)), had?.asks),
      named: latest(others.filter(names), had?.named),
    }
    if (thread) {
      const start = all.find((m) => !m.reply)
      if (start) Object.assign(conv, { first: start.at, top: start.user === me ? '' : start.at, title: lineOf(start, nameOf, MAX.title, true) })
      // It belongs among these and is not: it was deleted, and its words go too.
      else if (had?.first && !older(had.first)) Object.assign(conv, NO_START)
      else if (had?.first !== undefined) Object.assign(conv, { first: had.first, top: had.top, title: had.title })
      if (had?.r !== undefined) conv.r = had.r
    }
    if (had?.mark) conv.mark = had.mark
    out.set(id, conv)
  }
  return out
}

/** A thread's read time as it is kept: `null` when the person does not follow it, which Google says with 1970. */
export const threadTime = (answer) => {
  const n = nanos(answer?.lastReadTime)
  return n ? stamp(n) : null
}

/**
 * What Google has as unread in a conversation, by its read times: { start, reply }. In one line of talk it is all `start`. `upTo`: only
 * what came until then counts. Of replies the newest alone is known. When that came later, there may be others before it: in a thread the
 * person follows a read time says so to Google, and in another one it would make them follow it, with all that came since unread.
 */
export function unreadIn(space, conv, upTo = null) {
  const late = (at) => upTo !== null && after(at, upTo)
  const since = (at, read) => Boolean(at) && after(late(at) ? upTo : at, read)
  if (conv.id === space.id) return { start: since(conv.last.at, space.read), reply: false }
  return { start: !late(conv.top) && since(conv.top, space.read), reply: conv.r ? since(conv.reply, conv.r) : !late(conv.asks) && since(conv.asks, space.read) }
}
export const isUnread = (space, conv, upTo = null) => {
  const { start, reply } = unreadIn(space, conv, upTo)
  return start || reply
}

/** What the person's own mark says over Google's read times, where Google did not take it; undefined for nothing. */
export const markOf = (conv) => (conv.mark && !after(conv.last.at, conv.mark.to) ? conv.mark.read : undefined)

/** Whether it is read, as it is shown: the person's mark first. */
export const isRead = (space, conv) => markOf(conv) ?? !isUnread(space, conv)

/**
 * The feed's item.
 * @param {{ read: boolean, nameOf: (id: string) => string, people: string }} o `people`: who is in a chat without a name
 */
export function itemOf(space, conv, { read, nameOf, people }) {
  const { last } = conv
  const thread = conv.id !== space.id
  const who = whoOf(last, nameOf)
  const place = space.kind === 'dm' ? 'Direct message' : space.name || (space.kind === 'group' ? 'Group chat' : 'Space')
  // Inbox shows a title and the newest words, and no place: a thread's has its space, and how it began once there is an answer.
  const name = space.kind === 'dm' ? place : space.name || people || place
  const title = thread && conv.title && last.at !== conv.top ? `${name}: ${conv.title}` : name
  // In one line of talk an old mention is no news: what counts is what is not read, or the newest message.
  const named = thread ? Boolean(conv.named) : Boolean(conv.named) && (read ? conv.named === last.at : after(conv.named, space.read) || conv.named === last.at)
  return {
    id: conv.id,
    rev: last.part,
    title: cut(title || place, MAX.title),
    time: iso(last.at),
    read,
    ...(last.text ? { preview: last.text } : {}),
    ...(who || last.address ? { from: { ...(who ? { name: who } : {}), ...(last.address ? { address: last.address } : {}) } } : {}),
    to: space.kind === 'dm' ? 'direct' : 'group',
    ...(named ? { mentionsMe: true } : {}),
    place,
  }
}

/** The name of who wrote a message, '' when nobody knows it. */
export const whoOf = ({ user, bot, who }, nameOf) => who || nameOf(user) || (bot ? 'A Chat app' : '')

/** Whether something read back from the storage is a space with its conversations as they are kept: { ...space, convs: [...] }. */
export function isKept(s) {
  const time = (v) => v === '' || (typeof v === 'string' && nanos(v) !== null)
  const conv = (c) =>
    (c?.id === s.id || (isThread(c?.id) && c.id.startsWith(`${s.id}/`))) &&
    time(c.last?.at) &&
    c.last.at !== '' &&
    [c.last.part, c.last.user, c.last.who, c.last.address, c.last.text].every((v) => typeof v === 'string') &&
    /^[A-Za-z0-9_.-]{1,100}$/.test(c.last.part) &&
    [c.reply, c.asks, c.named].every(time) &&
    (c.top === undefined || (time(c.top) && typeof c.title === 'string')) &&
    (c.id === s.id || c.top !== undefined) &&
    (c.first === undefined || time(c.first)) &&
    (c.r === undefined || c.r === null || time(c.r)) &&
    (c.mark === undefined || (typeof c.mark?.read === 'boolean' && [c.mark.to, c.mark.s, c.mark.r].every(time)))
  return (
    isSpace(s?.id) &&
    ['dm', 'group', 'space'].includes(s.kind) &&
    typeof s.threaded === 'boolean' &&
    typeof s.name === 'string' &&
    s.uri === uriOf(s.uri) &&
    [s.active, s.read, s.from, s.to].every(time) &&
    Array.isArray(s.people) &&
    s.people.every(isUser) &&
    Array.isArray(s.convs) &&
    s.convs.every(conv)
  )
}
