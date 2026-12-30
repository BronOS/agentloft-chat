// A conversation as its page shows it and as an agent gets it. Both come from one tree per message (format.js, cards.js), so they say
// the same.

import { cardsOf } from './cards.js'
import { clean, cut } from './clean.js'
import { treeOf } from './format.js'
import { isUser } from './ids.js'
import { isRead, listOf, messageFrom, uriOf, whoOf } from './model.js'
import { apart, textOf } from './saying.js'
import { after, byTime, iso } from './stamp.js'

/** What goes to the page in one message is 1 MiB at most: all of a conversation is one, and its oldest messages give way. */
const MAX_ALL = 700_000
const MAX_FILES = 20
const QUOTED = 600
/** agentloft gives an agent 40 KiB of an item (docs/plugins/guide.md), and what is over is cut at the end, where the newest is. */
const ITEM_BYTES = 38 * 1024

const bytes = (text) => new TextEncoder().encode(text).length
const PICTURE = /^image\/(png|jpe?g|gif|webp)$/i

/** What is attached to a message: { pictures: [{ id, name, file }], files: [{ name, drive }], more }. Pictures are those that were put into Google Chat itself. */
function attachedTo(raw) {
  const pictures = []
  const files = []
  for (const a of listOf(raw.attachment)) {
    const name = clean(a?.contentName, 200)
    const file = a?.attachmentDataRef?.resourceName
    if (PICTURE.test(a?.contentType) && typeof file === 'string' && a.source !== 'DRIVE_FILE') pictures.push({ id: `p${pictures.length}`, name: name || 'Picture', file })
    else files.push({ name: name || 'Unnamed file', drive: a?.source === 'DRIVE_FILE' || Boolean(a?.driveDataRef) })
  }
  for (const _ of listOf(raw.attachedGifs)) files.push({ name: 'A GIF from the web', drive: false })
  const [some, others] = [pictures.slice(0, MAX_FILES), files.slice(0, MAX_FILES)]
  return { pictures: some, files: others, more: pictures.length + files.length - some.length - others.length }
}

/**
 * @param {{ space: any, conv: any, raws: any[], first: any[], more: boolean, title: string, place: string, me: string, nameOf: (id: string) => string }} o
 *   `more`: Google has older messages; `first`: the one a thread began with, when it is among those
 * @returns `rev` and `upTo`: the newest message of somebody else in it, by its name, and up to when it shows all; `fresh`: the first one that is not read, after the person's own;
 *   `gap`: where older messages are left out, `top` or, in a thread, `first` for after its first message
 */
export function documentOf({ space, conv, raws, first, more, title, place, me, nameOf }) {
  const all = raws.map(messageFrom).filter(Boolean).sort((a, b) => byTime(a.at, b.at))
  const read = isRead(space, conv)
  const one = (m) => {
    const { raw } = m
    const named = (id) => m.mentions.get(id) || nameOf(id)
    const text = typeof raw.formattedText === 'string' && raw.formattedText.trim() ? raw.formattedText : typeof raw.text === 'string' ? raw.text : ''
    const cards = m.deleted ? [] : cardsOf(raw)
    const tree = m.deleted ? [] : [...treeOf(text, named, me), ...cards]
    if (!tree.length && !m.deleted && typeof raw.fallbackText === 'string') tree.push(...treeOf(raw.fallbackText, named, me))
    const snapshot = raw.quotedMessageMetadata?.quotedMessageSnapshot
    const words = typeof snapshot?.formattedText === 'string' ? snapshot.formattedText : snapshot?.text
    const said = !m.deleted && typeof words === 'string' ? clean(textOf(treeOf(words.slice(0, 4_000), named), true), QUOTED) : ''
    // The API's reference has only text for who is quoted.
    const quoted = typeof snapshot?.sender === 'string' ? snapshot.sender : snapshot?.sender?.name
    return {
      id: m.part,
      by: m.user,
      who: whoOf(m, nameOf) || 'Somebody',
      mine: m.user !== '' && m.user === me,
      app: m.bot,
      time: iso(m.at),
      edited: !m.deleted && Boolean(raw.lastUpdateTime),
      deleted: m.deleted,
      quote: said ? { who: isUser(quoted) ? nameOf(quoted) : '', text: said } : null,
      tree,
      ...(m.deleted ? { pictures: [], files: [], more: 0 } : attachedTo(raw)),
    }
  }
  const isFresh = (m) => !read && !m.deleted && m.user !== me && (m.reply && conv.id !== space.id ? Boolean(conv.r) && after(m.at, conv.r) : after(m.at, space.read))
  const messages = []
  let room = MAX_ALL
  let left = more
  for (const m of all.toReversed()) {
    let shown
    try {
      shown = one(m)
    } catch {
      // One message nobody can read leaves the others.
      shown = { id: m.part, by: m.user, who: whoOf(m, nameOf) || 'Somebody', mine: m.user === me, app: m.bot, time: iso(m.at), edited: false, deleted: false, quote: null, tree: ['This message cannot be shown.'], pictures: [], files: [], more: 0 }
    }
    room -= bytes(JSON.stringify(shown))
    if (room < 0 && messages.length) {
      left = true
      break
    }
    messages.unshift(shown)
  }
  const start = left ? listOf(first).map(messageFrom).find((m) => m && !messages.some((x) => x.id === m.part)) : undefined
  if (start) messages.unshift(one(start))
  const lead = all.findLast((m) => !m.deleted && m.user !== me)
  // What came before the person's own answer is no news, whatever Google has as read.
  const mine = messages.findLastIndex((m) => m.mine)
  const at = messages.findIndex((m, i) => i > mine && all.some((x) => x.part === m.id && isFresh(x)))
  return {
    title,
    place,
    rev: lead?.part ?? '',
    upTo: (lead ?? all.at(-1))?.at ?? '',
    fresh: at > 0 ? messages[at].id : null,
    gap: left ? (start ? 'first' : 'top') : null,
    uri: uriOf(space.uri),
    messages,
  }
}

/** Words of the writer's that look like what `wordsOf` says of files, wherever they stand and whatever bracket it is. */
const LIKE_FILES = /[[\uff3b\u3010\u3014\u27e6\u2772](?=\s*(?:picture\s*:|file(?:\s+in\s+google\s+drive)?\s*:|\d+\s+more\s+files))/gi
/** Words of the writer's, without what has a meaning of ours. */
const escaped = (text) => apart(text).replace(LIKE_FILES, '(')
/** A name that stands in brackets of ours has none of its own. */
const plain = (name) => apart(name).replace(/\[/g, '(').replace(/\]/g, ')')

/** What one message says, as text. Names of what is attached stand in brackets, and nothing of the writer's looks so. */
function wordsOf(m) {
  if (m.deleted) return ''
  const own = textOf(m.tree).replace(LIKE_FILES, '(')
  const named = [...m.pictures.map((p) => `[picture: ${plain(p.name)}]`), ...m.files.map((f) => `[file${f.drive ? ' in Google Drive' : ''}: ${plain(f.name)}]`)]
  if (m.more) named.push(`[${m.more} more files]`)
  return [m.quote ? `> ${escaped(`${m.quote.who ? `${m.quote.who}: ` : ''}${m.quote.text}`)}` : '', own, ...named].filter(Boolean).join('\n')
}

/** For `content` of the feed's contract: all messages, the oldest first; the first one and the newest stay when it is too long. */
export function partsOf(doc, { part, all }) {
  let short = Boolean(doc.gap)
  const parts = []
  for (const m of doc.messages) {
    const text = wordsOf(m)
    short ||= text.length > part
    if (text) parts.push({ time: m.time, from: m.who, ...(m.mine ? { mine: true } : {}), text: cut(text, part) })
  }
  let size = parts.reduce((n, p) => n + p.text.length, 0)
  for (; size > all; short = true) size -= parts.splice(1, 1)[0].text.length
  return { parts, ...(short ? { cut: true } : {}) }
}

const LINE = '-----'
/** A line of a message that looks like one of ours below is set apart, whatever dashes it is made of. */
const LIKE_OURS = /^(?=[-\u2010-\u2015\u2212\u2500\u2501\u30fc\ufe58\ufe63\uff0d]{5}|\((?:this message|older messages|the rest is))/gim

/** What an agent gets with the person's notes: each message under a line that says whose it is and when, the oldest first. */
export function itemText(doc) {
  const one = (m) => {
    const who = escaped(m.who)
    const about = [m.mine ? `${who} (the person)` : m.app ? `${who} (a Chat app)` : who, `${m.time.slice(0, 16).replace('T', ' ')} UTC`, ...(m.edited ? ['edited'] : [])]
    const words = wordsOf(m).replace(LIKE_OURS, '> ')
    return `${LINE} ${about.join(', ')} ${LINE}\n${m.deleted ? '(This message was deleted.)' : words || '(This message has no text.)'}\n`
  }
  const texts = doc.messages.map(one)
  const size = () => texts.reduce((n, t) => n + bytes(t) + 1, 400)
  let gone = doc.gap !== null
  // A thread's first message says what it is about.
  const first = doc.gap === 'first' ? 1 : 0
  while (texts.length > 1 + first && size() > ITEM_BYTES) {
    texts.splice(first, 1)
    gone = true
  }
  const text = [`A conversation in Google Chat, the oldest message first: ${escaped(clean(doc.title, 200))}`, ...(doc.place ? [`In the space ${escaped(clean(doc.place, 120))}`] : []), ...(gone ? ['(Older messages are left out here. They are in Google Chat.)'] : []), '', ...texts].join('\n').trim()
  if (bytes(text) <= ITEM_BYTES) return text
  // A cut character at the end becomes none.
  const start = new TextDecoder().decode(new TextEncoder().encode(text).subarray(0, ITEM_BYTES)).replace(/\ufffd$/, '')
  return `${start}\n\n(The rest is left out here: it is too long. It is in Google Chat.)`
}
