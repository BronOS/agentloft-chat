// Google Chat as a source of Inbox (docs/plugins/inbox-feed.md): it looks at the chats now and then, holds the list, and answers for it.
//
// - One loop does all the looking, so looks never pile up: the next one is due so long after the last one ended. Signed out it
//   waits for a sign-in, with no timer at all. What Google refuses makes it wait longer each time.
// - What it holds belongs to one account (`account.owner`). When that changes the list is gone at once, here and then in the
//   storage; what was asked for the old account ends as `cancelled`, and its answer goes nowhere.
// - What Google said last (`#spaces`), what the person marked and Google did not take (`conv.mark`, marking.js) and the marks on their
//   way (readstate.js) are three things: an item shows the last one there is, and a look changes what is under it.

import { whyFailed } from './account.js'
import { clean, cut } from './clean.js'
import { documentOf, partsOf } from './document.js'
import { Feed } from './feed.js'
import { ChatError } from './http.js'
import { spaceOf } from './ids.js'
import { Keep } from './keep.js'
import { background, CEILING, DAY, deadline, lanes, Latch, MINUTE, Pace, queues } from './limit.js'
import { moved, planOf, review, settle } from './marking.js'
import { isKept, isRead, itemOf, lineOf, MAX, messageFrom, NO_START, threadTime, unreadIn } from './model.js'
import { Names } from './names.js'
import { poll } from './poll.js'
import { Marks } from './readstate.js'
import { ms, nanos, stamp } from './stamp.js'
import { say } from './words.js'

/** Items of one source, as the feed has it. */
const MOST = 1_000
/** Unread ones are looked for so far back, however many days of read ones the person wants. */
const UNREAD_DAYS = 30
/** Every space is looked at so often: a conversation marked unread in Google Chat shows no other way. */
const ALL_EVERY = 10
const ALL_MS = 20 * MINUTE
/** All messages of the list are read again so often: one that was edited or deleted moves nothing that says so. */
const TEXTS_MS = 6 * 60 * MINUTE
/** The first wait after a failure, doubled each time up to the last one. Google asks for that:
 * https://developers.google.com/workspace/chat/limits#exponential-backoff */
const RETRY = { network: 30_000, busy: MINUTE, other: 5 * MINUTE }
const RETRY_MAX = { network: 10 * MINUTE, busy: 60 * MINUTE, other: 60 * MINUTE }
/** After an answer that works again, so long after the failure at the earliest. */
const SOON_MS = 10_000
const KEEP_AFTER_MS = 2_000
const SHOW_EVERY_MS = 500
export const MOST_IDS = 100
/** Marks go to so many spaces at once. */
const MARKS_AT_ONCE = 4
/** Inbox waits a minute for its marks. */
const MARKS_MS = 50_000
/** Names that are kept: what is kept with them is one value, of 1 MiB at most. The others are asked for again. */
const NAMES = 2_000
/** After another text. */
const TEXT_AGAIN_MS = 2_000
const TEXT = { aMinute: 20, part: 10_000, all: 50_000 }
/** The newest messages of an opened conversation. */
const WHOLE = 100

/** While one of these is wrong no message comes; any other is about a sign-in beside the one that works, or about marks or names. */
const STOPS = new Set(['apiOff', 'noAccess', 'personal', 'refused', 'wait', 'network', 'odd', 'locked', 'nobody'])
/** These may be about one space, thread or file alone. */
const ALONE = new Set(['spaceRead', 'threadRead', 'messages', 'mentions', 'file', 'setSpaceRead', 'setThreadRead'])

/** Why a mark or a text failed, as the contract's reasons. */
const FAILED = {
  notFound: ['notFound', 'It is no longer in Google Chat.'],
  cancelled: ['signedOut', 'Google Chat was signed out meanwhile.'],
  busy: ['busy', 'Google Chat asks to wait. Try again in a few minutes.'],
  network: ['offline', 'Google Chat cannot be reached.'],
  noApp: ['refused', 'Your Google app has no “Chat app configuration” yet: Google Chat’s settings say what to do.'],
}
const whyOf = (e) => {
  if (e?.name === 'AccountError' && e.why === 'network') return FAILED.network
  if (e?.name === 'AccountError') return [e.why === 'locked' || e.why === 'refused' ? 'refused' : 'signedOut', e.message]
  return FAILED[e?.kind] ?? ['refused', 'Google Chat did not do it.']
}

export const daysOf = (values) => ([1, 3, 7, 30].includes(Number(values?.days)) ? Number(values.days) : 7)
const cancelled = () => new ChatError('cancelled', 'It was given up.')

export class Source {
  #o
  #own = background()
  #pace
  #latch
  #keepLatch
  #feed
  #keep
  #marks
  #names
  #onePage = lanes(1)
  /** Marks of one space move the same read time, so one after another. */
  #inSpace = queues(MARKS_AT_ONCE)
  /** By space: how many marks nobody answered. */
  #lost = new Map()
  #texts = []
  /** The text of one is on its way to a program that asked. */
  #texting = false

  /** Whose list this is: `undefined` before the first look at the account. */
  #owner
  #settings = null
  /** By id, as poll.js makes them, with `wrote`: when a mark moved one of its read times, by `#beat`. */
  #spaces = new Map()
  #beat = 0
  #at = null
  #capped = false
  /** Of some space not all is known back to the first day there is: too much was written in it. */
  #partly = false
  /** Read for the first time, and not to the end yet. */
  #filling = false
  /** Why no look is made just now, until the next one goes well. @type {{ why: string, until: string } | null} */
  #trouble = null

  #looks = 0
  /** Spaces that could not be read, by id: in which of all looks the last time. */
  #failedIn = new Map()
  #count = 0
  #allAt = 0
  /** When all messages were read, by the wall clock, over a restart too. */
  #textsAt = 0
  #anew = false
  #due = 0
  #failed = 0
  #failedAt = 0
  /** The account's own problem stops all calls, by the last that was heard. */
  #accountStops = false
  #looking = null
  /** Who waits for the end of a look: each is told whether it went well. */
  #asked = []
  #stopped = false
  #unkept = false
  #wasSignedIn = false
  /** The ids of each call that marks many: the list is made once for all of them, and not for each. */
  #many = new Set()

  /**
   * @param {{ account: import('./account.js').Account, storage: object, emit: (project: string, event: string, data: object) => Promise<void>,
   *   time: import('./limit.js').Time, warn: (what: string) => void, changed: () => void,
   *   refusal: (code: string, message: string, more?: object) => Error, random?: () => number,
   *   chats?: { seen(space: object): void, shown(): void, looked(): void } }} o
   *   `refusal` makes the errors a caller gets; `changed` is told when `problem` may be another; `chats` are the opened ones
   *   (chats.js): each hears of a look at its space, that the list may be another, and that a look went well
   */
  constructor(o) {
    this.#o = { random: Math.random, ...o }
    const { account, time, emit, storage, warn } = this.#o
    this.#pace = new Pace(time)
    this.#latch = new Latch(time)
    this.#keepLatch = new Latch(time)
    this.#keep = new Keep({ store: storage, time, warn })
    this.#names = new Names(() => time.now(), () => ({ id: account.user, name: clean(account.name, MAX.name) }))
    this.#feed = new Feed({ emit, time, state: { state: 'signedOut', text: '', at: null } })
    this.#marks = new Marks({
      send: (id, read, upTo, signal) => {
        const [owner, space] = [this.#owner, spaceOf(id)]
        const lost = this.#lost.get(space)
        return this.#inSpace(space, async () => {
          const late = () => new ChatError('network', 'Google Chat did not answer in time.')
          // One of the same space, made before, got no answer: each of many would take that long.
          if (signal?.aborted || this.#lost.get(space) !== lost) throw late()
          try {
            await this.#send(id, read, upTo, owner, signal)
          } catch (e) {
            if (signal?.aborted) throw late()
            if (whyOf(e) === FAILED.network) this.#lost.set(space, (lost ?? 0) + 1)
            throw e
          }
        })
      },
      done: () => {},
      changed: (id) => [...this.#many].some((ids) => ids.has(id)) || this.#show(),
    })
  }

  /** Starts, and answers once what was kept is there. Call it where no handler runs, after the account has started. */
  async start() {
    await this.#adopt()
    void this.#feed.run()
    void this.#lookOn()
    void this.#keepOn()
  }

  // What it is told

  /** The account may be another, or have another problem. */
  accountChanged() {
    // Before anything is waited for: nothing of the old account is shown from here on.
    const { account } = this.#o
    if (this.#owner !== undefined && account.owner !== this.#owner) this.#clear()
    // What the last sign-in was refused is not held against a new one.
    if (account.signedIn && !this.#wasSignedIn) {
      this.#due = this.#failed = 0
      if (!this.#pace.held()) this.#trouble = null
    }
    this.#wasSignedIn = account.signedIn
    // Google answers again, whoever asked: no need to wait the failure out.
    const stops = STOPS.has(account.status().problem?.why)
    if (this.#accountStops && !stops && this.#failed) this.#due = Math.min(this.#due, this.#failedAt + SOON_MS)
    this.#accountStops = stops
    this.#tell()
    this.#latch.wake()
  }

  /** Google asks to be left alone for so long, whatever it was asked for. */
  hold(time) {
    this.#pace.hold(time)
    this.#heldUp('wait', this.#pace.held())
  }

  settings(values) {
    const next = {
      days: daysOf(values),
      every: Math.min(Math.max(Number(values?.minutes) || 2, 1), 60) * MINUTE,
      fullText: values?.fullText !== false,
    }
    const was = this.#settings
    this.#settings = next
    if (was && (was.fullText !== next.fullText || was.days !== next.days)) this.#feed.sync()
    if (was && was.days !== next.days) this.#show()
    if (was?.every !== next.every) this.#due = Math.min(this.#due, this.#o.time.steady() + next.every)
    this.#latch.wake()
  }

  projects(ids) {
    this.#feed.on(ids)
  }

  /** Looks at all of it now, or as soon as Google lets it. */
  again() {
    this.#anew = true
    this.#due = 0
    this.#looking?.abort()
    this.#latch.wake()
  }

  /**
   * The person asks for what is new: a look as the clock would make it, now. Answers once it is over, `looked` says whether it went well. One
   * that is under way counts, and while Google asks to wait there is none.
   */
  refresh() {
    if (this.#stopped || !this.#owner || !this.#o.account.signedIn || !this.#settings || this.#pace.held()) return Promise.resolve({ looked: false })
    if (!this.#looking) {
      // The person's press is no reason to wait longer after the next failure.
      this.#due = this.#failed = 0
      this.#latch.wake()
    }
    return new Promise((go) => this.#asked.push(go))
  }

  #answer(looked) {
    for (const go of this.#asked.splice(0)) go({ looked })
  }

  /** Keeps what is not kept yet: the plugin stops. */
  async stop() {
    this.#stopped = true
    this.#answer(false)
    this.#looking?.abort()
    this.#unkept = true
    await this.#keepNow()
  }

  /** Why no message comes, in words for the settings page; `until`: when the next look is. */
  get problem() {
    return this.#trouble && { ...say(this.#trouble.why), until: this.#trouble.until }
  }

  // The contract

  describe() {
    const s = this.#o.account.status()
    const { days, fullText } = this.#settings ?? { days: 7, fullText: true }
    return {
      name: 'Google Chat',
      scope: `Unread chats, and read ones of the last ${days === 1 ? 'day' : `${days} days`}`,
      gives: 'items',
      can: ['open', 'setRead', 'refresh', ...(fullText ? ['content'] : []), ...(s.hasClient ? ['signIn'] : [])],
    }
  }

  snapshot(args) {
    const after = args?.after
    if (after !== undefined && after !== null && typeof after !== 'string') {
      throw this.#o.refusal('badParams', 'after is what a page gave as next')
    }
    return this.#feed.page(after)
  }

  /**
   * Marks what the list has. The contract names items by their ids alone: when a newer message came into the list and the caller has not
   * heard of it yet, the mark goes over that one too. In a view it cannot (chats.js): there the page says what it has drawn.
   */
  async setRead(args) {
    const { ids, read } = args ?? {}
    if (!Array.isArray(ids) || !ids.length || ids.length > MOST_IDS || !ids.every((i) => typeof i === 'string')) {
      throw this.#o.refusal('badParams', `ids are 1 to ${MOST_IDS} ids of items`)
    }
    if (typeof read !== 'boolean') throw this.#o.refusal('badParams', 'read is true or false')
    if (this.#marks.full) throw this.#o.refusal('limited', 'Too many marks are on their way to Google Chat.', { retryMs: 10_000 })
    // The oldest first: the space's read time goes over a thread only when those before it are read.
    const at = (id) => ms(this.#conv(id)?.last.at)
    const all = [...new Set(ids)].sort((a, b) => at(a) - at(b))
    const many = new Set(all)
    this.#many.add(many)
    const { signal, done } = deadline(this.#o.time, MARKS_MS)
    // One that waits for its turn hears of that only then.
    const late = new Promise((go) => signal.addEventListener('abort', () => go({ reason: FAILED.network[0], text: FAILED.network[1] })))
    const marking = all.map((id) => Promise.race([this.mark(id, read, undefined, signal), late]))
    // They all are on their way by now: once they show, and once they are settled.
    await this.#own(() => this.#show())
    const failed = await Promise.all(marking).finally(() => (done(), this.#many.delete(many)))
    this.#show()
    return { done: all.filter((_, i) => !failed[i]), refused: all.flatMap((id, i) => (failed[i] ? [{ id, ...failed[i] }] : [])) }
  }

  /**
   * Marks a conversation up to `upTo`, the newest message the person saw, which is the one in the list when nobody says it. Answers
   * null, or { reason, text } when it was refused.
   */
  async mark(id, read, upTo = this.#conv(id)?.last.at, signal) {
    try {
      if (!upTo) throw new ChatError('notFound', 'It is not in the list.')
      await this.#own(() => this.#marks.set(id, read, upTo, signal))
      return null
    } catch (e) {
      // Google may have taken it all the same.
      if (e?.kind !== 'cancelled') this.#recheck(id)
      const [reason, text] = whyOf(e)
      return { reason, text }
    }
  }

  /** What a conversation says, message by message; `null` when it is not there, is another by now, or may not be given. */
  async content(args) {
    const { id, rev } = args ?? {}
    if (typeof id !== 'string' || typeof rev !== 'string') throw this.#o.refusal('badParams', 'id and rev are an item’s')
    const there = () => this.#settings?.fullText && this.item(id) && this.#conv(id)?.last.part === rev
    if (!there()) return null
    const now = this.#o.time.steady()
    this.#texts = this.#texts.filter((at) => now - at < MINUTE)
    if (this.#texts.length >= TEXT.aMinute) {
      throw this.#o.refusal('limited', `At most ${TEXT.aMinute} texts a minute.`, { retryMs: Math.ceil(this.#texts[0] + MINUTE - now) })
    }
    // One at a time, and nobody waits in line: a caller may be gone when its turn comes.
    if (this.#texting) throw this.#o.refusal('limited', 'One text is fetched at a time.', { retryMs: TEXT_AGAIN_MS })
    this.#texting = true
    this.#texts.push(now)
    let doc
    try {
      doc = await this.#own(() => this.#whole(id, this.#owner))
    } catch (e) {
      if (e?.kind === 'notFound' || e?.kind === 'cancelled') return null
      const [reason, text] = whyOf(e)
      throw this.#o.refusal('unavailable', text, { reason, ...(e?.retryMs ? { retryMs: e.retryMs } : {}) })
    } finally {
      this.#texting = false
    }
    // Switched off, signed out or answered meanwhile.
    if (!there()) return null
    // The list has not heard of a newer message yet, or this one was deleted.
    if (doc.rev !== rev) {
      this.#recheck(id)
      return null
    }
    return { rev, ...partsOf(doc, TEXT) }
  }

  // For an opened conversation (chats.js). All of it is asked for the account there is, at the pace of a text.

  /**
   * What the list says of a conversation, with the mark on its way: { title, place, who, read, kept, rev, active, uri }; undefined when it is not
   * there. `place`: the space a thread is in, else ''. `kept`: a mark that Google does not have, `read`, `unread`, or `refused` for a thread's that it did not take; else null.
   */
  item(id) {
    const space = this.#spaces.get(spaceOf(id))
    const conv = space?.convs.get(id)
    if (!conv) return undefined
    const { title, from, place } = this.#itemOf(space, conv)
    const who = from?.name ?? ''
    const start = id === space.id ? '' : conv.title
    // In Google Chat's own way: a direct message has the name of who it is with.
    return {
      title: start || (space.kind === 'dm' && who ? who : title),
      place: start && place !== start ? place : '',
      who,
      read: this.#marks.of(id, isRead(space, conv)),
      kept: this.#marks.has(id) || !conv.mark ? null : !conv.mark.read ? 'unread' : unreadIn(space, conv).start ? 'read' : 'refused',
      rev: conv.last.part,
      active: space.active,
      uri: space.uri,
    }
  }

  /**
   * A conversation as its page shows it (document.js), also one that is not in the list: it may be too old for it, or many newer ones may
   * have come. `was`: what the page shows now.
   */
  whole(id, was) {
    const owner = this.#owner
    return this.#own(() => this.#onePage(() => this.#whole(id, owner, was)))
  }

  /** Whether the list is what Google has: what is not in it then is not listed. */
  get isRead() {
    return Boolean(this.#at) && !this.#filling
  }

  async #whole(id, owner, was) {
    const how = { owner, ceiling: CEILING.text }
    const space = this.#spaces.get(spaceOf(id)) ?? { id: spaceOf(id), read: '', uri: was?.uri ?? '' }
    // Nobody knows what is read in one that is not listed: nothing in it is said to be new.
    const conv = space.convs?.get(id) ?? { id, last: { at: '' }, top: '', reply: '', asks: '' }
    const of = id === space.id ? { space: id } : { thread: id }
    const answer = await this.#ask('messages', { ...of, size: WHOLE, deleted: true }, how)
    if (!Array.isArray(answer?.messages ?? [])) throw new ChatError('bad', 'Google’s answer is no list.')
    const raws = answer?.messages ?? []
    const more = Boolean(answer?.nextPageToken)
    // What a long thread is about says its first message.
    const first = more && of.thread ? ((await this.#ask('messages', { ...of, size: 1, oldest: true, deleted: true }, how).catch(() => null))?.messages ?? []) : []
    const met = this.#names.learn([...raws, ...first])
    await this.#names.look(met, (name, args) => this.#ask(name, args, how)).catch(() => {})
    if (this.#owner !== owner) throw cancelled()
    const nameOf = (user) => this.#names.of(user)
    let start = ''
    if (of.thread && (first.length || !more)) {
      const root = [...raws, ...first].map(messageFrom).find((m) => m && !m.reply && !m.deleted)
      start = root ? lineOf(root, nameOf, MAX.title, true) : ''
      // It was edited or deleted since the list was made: that has its words too.
      const listed = this.#conv(id)
      if (listed && listed.title !== start) {
        Object.assign(listed, root ? { title: start } : NO_START)
        this.#show()
      }
    }
    const { title, place } = this.item(id) ?? { title: start || (of.thread ? '' : was?.title), place: was?.place }
    return documentOf({ space, conv, raws, first, more, title: title || 'Conversation', place: place ?? '', me: this.#o.account.user, nameOf })
  }

  /** The bytes of a file somebody put into a message. */
  file(name, options) {
    const owner = this.#owner
    return this.#own(() => this.#ask('file', { file: name }, { owner, ceiling: CEILING.text, ...options }))
  }

  // Marks

  #conv(id) {
    return this.#spaces.get(spaceOf(id))?.convs.get(id)
  }

  async #send(id, read, upTo, owner, signal) {
    const how = { owner, ceiling: CEILING.mark, signal }
    const at = () => {
      const space = this.#spaces.get(spaceOf(id))
      const conv = space?.convs.get(id)
      if (this.#owner !== owner) throw cancelled()
      if (!conv) throw new ChatError('notFound', 'It is not in the list.')
      return { space, conv }
    }
    const { space: s, conv: c } = at()
    const plan = planOf(s, c, read, upTo)
    // A look may put another object in its place at any `await`.
    if (plan.thread) {
      const answer = await this.#ask('setThreadRead', { thread: id, time: plan.thread }, how)
      const { space, conv } = at()
      conv.r = threadTime(answer)
      if (conv.mark) conv.mark.r = conv.r ?? ''
      space.wrote = ++this.#beat
    }
    if (plan.space) {
      const answer = await this.#ask('setSpaceRead', { space: s.id, time: plan.space }, how)
      const { space } = at()
      moved(space, nanos(answer?.lastReadTime) ? stamp(answer.lastReadTime) : plan.space)
      space.wrote = ++this.#beat
    }
    const { space, conv } = at()
    settle(space, conv, read, upTo)
    review(space)
  }

  // The list

  #itemOf(space, conv) {
    const nameOf = (id) => this.#names.of(id)
    const people = space.people.map(nameOf).filter(Boolean).join(', ')
    return itemOf(space, conv, { read: this.#marks.of(conv.id, isRead(space, conv)), nameOf, people: cut(people, MAX.title) })
  }

  /** What Inbox gets now. */
  #show() {
    const now = this.#o.time.now()
    const since = { read: now - (this.#settings?.days ?? 7) * DAY, unread: now - UNREAD_DAYS * DAY }
    const items = []
    for (const space of this.#spaces.values()) {
      for (const conv of space.convs.values()) {
        const item = this.#itemOf(space, conv)
        if (Date.parse(item.time) > (item.read ? since.read : since.unread)) items.push(item)
      }
    }
    items.sort((a, b) => (a.time < b.time ? 1 : -1))
    this.#capped = items.length > MOST
    this.#partly = [...this.#spaces.values()].some((s) => ms(s.from) > since.unread)
    this.#feed.set(items.slice(0, MOST).sort((a, b) => Number(a.read) - Number(b.read)))
    this.#unkept = true
    this.#keepLatch.wake()
    this.#o.chats?.shown()
  }

  #tell() {
    this.#feed.tell(this.#state())
  }

  #state() {
    const { account } = this.#o
    const s = account.status()
    const at = this.#at
    const p = s.problem
    const waiting = 'Finish the sign-in in your browser.'
    const line = (state, text, why) => ({ state, text: cut(text, MAX.text), at, ...(why ? { why } : {}) })
    // The secret store is locked: whose list to show nobody knows.
    if (!account.signedIn && account.owner === undefined && p) return line('error', p.title, p.why)
    if (!account.signedIn) {
      if (s.state === 'waiting') return line('signedOut', waiting, 'waiting')
      if (p) return line('signedOut', p.title, p.why)
      return s.hasClient ? line('signedOut', 'Not signed in to Google.') : line('signedOut', 'Your Google app is not set up yet.', 'setUp')
    }
    const stop = p && STOPS.has(p.why) ? p : this.#trouble && say(this.#trouble.why)
    if (stop) return { ...line('error', stop.title, stop.why), ...(this.#trouble ? { until: this.#trouble.until } : {}) }
    if (s.state === 'waiting') return line('ok', waiting, 'waiting')
    if (p) return line('ok', p.title, p.why)
    if (this.#filling || !at) return line('ok', 'Reading your chats for the first time.')
    return line('ok', this.#capped ? 'Only the newest 1,000 are here.' : this.#partly ? 'Of some busy spaces only the newest messages are looked at.' : '')
  }

  /** No look for so long: it is said, with the time of the next one. */
  #heldUp(why, wait) {
    const { time, changed } = this.#o
    this.#due = Math.min(this.#due, time.steady() + wait)
    this.#trouble = { why, until: new Date(time.now() + wait).toISOString() }
    this.#tell()
    changed()
  }

  #heldNoMore() {
    if (!this.#trouble) return
    this.#trouble = null
    this.#tell()
    this.#o.changed()
  }

  /** What is here of a space may be wrong by now: it is read again soon. */
  #recheck(id) {
    const space = this.#spaces.get(spaceOf(id))
    if (!space) return
    space.stale = true
    if (!this.#failed) this.#due = Math.min(this.#due, this.#o.time.steady() + SOON_MS)
    this.#latch.wake()
  }

  /** The account is another: nothing of the last one stays. */
  #clear() {
    this.#looking?.abort()
    this.#owner = undefined
    this.#marks.clear()
    this.#spaces.clear()
    this.#names.clear()
    this.#at = null
    this.#capped = this.#partly = this.#filling = this.#unkept = this.#anew = false
    this.#failed = this.#due = this.#looks = this.#allAt = this.#textsAt = 0
    if (!this.#pace.held()) this.#trouble = null
    this.#feed.set([])
    this.#lost.clear()
    this.#failedIn.clear()
    // In the storage too, whatever comes next.
    void this.#own(() => this.#keep.drop())
  }

  /** Takes up the account there is now, with what was kept of its list. */
  async #adopt() {
    const { account } = this.#o
    for (;;) {
      const owner = account.owner
      if (owner === undefined || owner === this.#owner) return
      const kept = await this.#keep.load(owner)
      if (account.owner !== owner) continue
      if (this.#owner !== undefined) this.#clear()
      this.#owner = owner
      if (kept) this.#take(kept)
      else {
        // Before Google is asked: a stop from here on must leave word that this minute may be used up.
        this.#unkept = true
        void this.#keepNow()
      }
      this.#tell()
      return
    }
  }

  #take({ head, entries }) {
    this.#feed.after(head.list)
    this.#filling = head.filling === true
    const left = Math.min(Number(head.minute?.until) - this.#o.time.now(), MINUTE + KEEP_AFTER_MS)
    if (left > 0 && head.minute.units > 0) this.#pace.before(Math.min(head.minute.units, CEILING.mark), left)
    this.#names.take(head.names)
    this.#at = typeof head.at === 'string' ? head.at : null
    this.#textsAt = Number(head.texts) || 0
    this.#add(entries)
    this.#show()
    this.#unkept = false
  }

  /** Spaces as they were kept. Of one that is here already it has only the marks that Google does not have. */
  #add(entries) {
    for (const s of entries.filter(isKept)) {
      const here = this.#spaces.get(s.id)
      if (!here) this.#spaces.set(s.id, { ...s, convs: new Map(s.convs.map((c) => [c.id, c])) })
      else {
        for (const { id, mark } of s.convs) {
          const conv = here.convs.get(id)
          if (mark && conv && !conv.mark) conv.mark = mark
        }
        review(here)
      }
    }
  }

  // Looking

  async #lookOn() {
    const { account, time } = this.#o
    while (!this.#stopped) {
      await this.#adopt()
      if (this.#owner === undefined || !account.signedIn || !this.#settings) {
        this.#answer(false)
        await this.#latch.wait()
        continue
      }
      const wait = Math.max(this.#due - time.steady(), this.#pace.held())
      if (wait > 0) {
        // Google asked to wait before the look began, maybe for hours.
        if (this.#pace.held()) this.#answer(false)
        await this.#latch.wait(wait)
        continue
      }
      await this.#look()
    }
  }

  /** One look, and when the next one is due. Never rejects. */
  async #look() {
    const { time, account } = this.#o
    const mine = (this.#looking = new AbortController())
    const now = time.steady()
    const anew = this.#anew
    const texts = anew || !(Math.abs(time.now() - this.#textsAt) < TEXTS_MS)
    const all = texts || this.#looks === 0 || this.#looks >= ALL_EVERY || now - this.#allAt >= ALL_MS
    const here = () => {
      if (mine.signal.aborted) throw cancelled()
    }
    this.#anew = false
    this.#count++
    // This one is under way: what wants another from here on says so.
    this.#due = Infinity
    let looked = false
    try {
      // Whose messages are the person's own has to be known first.
      if (!account.user) {
        const why = await this.#own(() => account.check())
        here()
        if (!account.user) throw why ?? new ChatError('nobody', 'Nobody said who the person is.')
      }
      let shown = time.steady()
      await poll({
        ask: async (name, args) => {
          const answer = await this.#ask(name, args, { ceiling: CEILING.list, signal: mine.signal })
          here()
          return answer
        },
        since: time.now() - UNREAD_DAYS * DAY,
        me: account.user,
        all,
        anew,
        texts,
        names: this.#names,
        box: {
          get: (id) => this.#spaces.get(id),
          beat: () => ++this.#beat,
          listed: (spaces) => {
            here()
            for (const [id, had] of this.#spaces) {
              const s = spaces.get(id)
              if (s) Object.assign(had, { name: s.name, uri: s.uri })
              else this.#spaces.delete(id)
            }
            this.#filling ||= !this.#spaces.size && spaces.size > 0
            this.#tell()
          },
          got: (space, beat) => {
            here()
            this.#failedIn.delete(space.id)
            this.#got(space, beat)
            // Not after each space: a full list would be an event for every one.
            if (time.steady() - shown < SHOW_EVERY_MS) return
            this.#show()
            shown = time.steady()
          },
          failedIn: (id) => this.#failedIn.get(id) ?? 0,
          failed: (id) => {
            this.#failedIn.set(id, this.#count)
            const had = this.#spaces.get(id)
            if (had) had.stale = true
          },
        },
      })
      here()
      this.#failed = 0
      // Google may have asked a mark to wait meanwhile.
      if (!this.#pace.held()) this.#heldNoMore()
      this.#at = new Date(time.now()).toISOString()
      this.#filling = false
      this.#looks = all ? 1 : this.#looks + 1
      if (all) this.#allAt = now
      if (texts) this.#textsAt = time.now()
      this.#o.chats?.looked()
      looked = true
      const every = Math.min(this.#settings.every, this.#pace.held() || Infinity)
      this.#due = Math.min(this.#due, time.steady() + every)
    } catch (e) {
      // A look given up for another one, or for another account.
      if (mine.signal.aborted) {
        if (this.#due === Infinity) this.#due = 0
        return
      }
      this.#anew ||= anew
      const wait = this.#waitAfter(e)
      this.#failedAt = time.steady()
      this.#due = this.#failedAt + wait
      if (e?.kind !== 'cancelled') this.#heldUp(e?.kind === 'nobody' ? 'nobody' : (whyFailed(e) ?? 'odd'), Math.max(wait, this.#pace.held()))
    } finally {
      if (this.#looking === mine) this.#looking = null
      this.#show()
      this.#tell()
      // One given up has another after it.
      if (!mine.signal.aborted) this.#answer(looked)
    }
  }

  /** A space as a look found it. What was marked while it was asked for is newer than the answer. */
  #got(space, beat) {
    const had = this.#spaces.get(space.id)
    const wrote = (had?.wrote ?? 0) > beat
    if (had) {
      if (wrote) Object.assign(space, { read: had.read, stale: true, wrote: had.wrote })
      for (const conv of space.convs.values()) {
        const was = had.convs.get(conv.id)
        if (wrote && was?.r !== undefined) conv.r = was.r
        if (was?.mark) conv.mark = was.mark
        else delete conv.mark
      }
    }
    review(space)
    this.#spaces.set(space.id, space)
    if (wrote) this.#due = Math.min(this.#due, this.#o.time.steady() + SOON_MS)
    this.#o.chats?.seen(space)
  }

  /** How long to leave Google alone after a failure: longer each time, a little different on each computer. */
  #waitAfter(e) {
    if (e?.kind === 'cancelled') return 1000
    // A store that is locked is soon open again, and nobody says so.
    const kind = e?.kind === 'network' || e?.why === 'network' || e?.why === 'locked' ? 'network' : e?.kind === 'busy' ? 'busy' : 'other'
    const wait = Math.min(RETRY[kind] * 2 ** Math.min(this.#failed++, 10), RETRY_MAX[kind])
    return wait * (1 + this.#o.random() / 5)
  }

  /** One call to Google, when the pace has room for it. `owner`: whose it is, when it had to wait for its turn: nobody else's. */
  async #ask(name, args, { ceiling, signal, owner = this.#owner, ...options }) {
    const { account } = this.#o
    const here = () => {
      if (!owner || account.owner !== owner || this.#owner !== owner) throw cancelled()
    }
    const may = () => {
      here()
      const held = this.#pace.held()
      if (held) throw new ChatError('busy', 'Google Chat asks to wait.', { retryMs: held })
    }
    may()
    try {
      await this.#pace.room(1, ceiling, signal)
    } catch {
      throw cancelled()
    }
    // It may have asked for that while this one waited.
    may()
    // For the word about this minute that is kept.
    this.#unkept = true
    this.#keepLatch.wake()
    const answer = await account.call(name, args, { ...options, ...(signal ? { signal } : {}), alone: ALONE.has(name) })
    here()
    return answer
  }

  // Keeping

  async #keepOn() {
    const { time } = this.#o
    while (!this.#stopped) {
      await this.#keepLatch.wait()
      // Many changes are one writing.
      const until = time.steady() + KEEP_AFTER_MS
      while (time.steady() < until) await new Promise((go) => time.after(until - time.steady(), go))
      if (!this.#stopped) await this.#keepNow()
    }
  }

  /**
   * What the next start has to know of this minute. After a stop it is what was used. While the plugin runs it is all that a
   * look may use: after a crash nobody knows what was asked since this was written.
   */
  #minute() {
    const used = this.#pace.used()
    const until = this.#o.time.now() + MINUTE
    return this.#stopped ? { until, units: used } : { until: until + KEEP_AFTER_MS, units: Math.max(used, CEILING.list) }
  }

  async #keepNow() {
    const owner = this.#owner
    if (!owner || !this.#unkept) return
    this.#unkept = false
    const still = () => this.#owner === owner && this.#o.account.owner === owner
    // What could not be read at the start may be by now.
    const rest = await this.#keep.rest()
    if (!still()) return
    if (rest.length) {
      this.#add(rest)
      this.#show()
      this.#unkept = false
    }
    const all = [...this.#spaces.values()]
    const people = new Set(all.flatMap((s) => [...s.people, ...[...s.convs.values()].map((c) => c.last.user)]))
    const head = { owner, list: this.#feed.list, names: this.#names.kept(people).slice(0, NAMES), at: this.#at, texts: this.#textsAt, filling: this.#filling, minute: this.#minute() }
    const entries = all.map(({ wrote: _, convs, ...s }) => ({ ...s, convs: [...convs.values()] }))
    if (!(await this.#keep.save(head, entries, still)) && still()) this.#unkept = true
  }
}
