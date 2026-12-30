// One look at Google Chat: which spaces have something new, and their newest messages. It keeps nothing itself: `box` is what the
// caller has, and hears of each space as it comes.
//
// - The list of spaces says when the last message of each came. That, and one search for what names the person and is not read, is all
//   for spaces where nothing happened.
// - Reading moves no such time. So a space is looked at too when something in it is unread or was marked, and now and then each one.
// - Of a space first its read time, then its newest messages when there may be new ones, then the read times of its threads that
//   have replies. One after another, for Google counts by space too: 15 reads a second.
// - One space that Google does not give costs itself. Only IN_A_ROW of them, with no answer in between, are a fault of the whole. A call
//   that nobody answers takes long, so as many of those end the look whatever comes in between, and nothing more is asked.

import { ChatError, ofOne } from './http.js'
import { isSpace, spaceOf } from './ids.js'
import { conversationsOf, isUnread, listOf, messageFrom, NO_START, spaceFrom, threadTime } from './model.js'
import { after, byTime, ms, nanos, stamp } from './stamp.js'

const PAGES = 5
const AT_ONCE = 4
const IN_A_ROW = 5
/** Messages of a space, a page. A space new here is read back to `since`, a known one to what is known: so many pages of one at most, */
const MESSAGES = 200
const DEEP = 10
/** and so many after the first ones in a look, a third of what a minute may have (limit.js). The next look goes on. */
const MORE = 200
/** Threads of a space that are kept. */
const THREADS = 150
/** The list of spaces may know of a message before the messages do: so often it is asked for again. A deleted one looks the same. */
const LAG = 3
/** Of a group chat without a name. */
const PEOPLE = 6

/** An answer that is none must not pass for an empty list: all that is here would go. */
const bad = () => new ChatError('bad', 'Google’s answer is no list.')

/**
 * @param {{
 *   ask: (name: string, args?: object) => Promise<any>, since: number, me: string, all: boolean, anew: boolean, texts?: boolean,
 *   names: import('./names.js').Names,
 *   box: { get(id: string): any, listed(spaces: Map<string, any>): void, beat(): number, got(space: any, beat: number): void, failed(id: string): void, failedIn(id: string): number },
 * }} o `since`: what is older is not looked at, in ms; `all`: also the read times of spaces where nothing seems to have happened;
 *   `box.failedIn`: in which look a space could not be read the last time, 0 for one that could be or was not tried;
 *   `texts`: also their messages, for what was edited or deleted; `anew`: all of it
 */
export async function poll({ ask, since, me, all, anew, texts = false, names, box }) {
  /** Why the look ends here. */
  let stop = null
  /** Calls nobody answered, and whether one for names was among them. */
  let lost = 0
  let nameless = false
  let more = MORE
  const start = stamp(BigInt(Math.trunc(since)) * 1_000_000n)
  const spaces = new Map((await everySpace()).filter((s) => s.active && ms(s.active) > since).map((s) => [s.id, s]))
  const hits = await mentions(spaces)
  box.listed(spaces)
  const todo = [...spaces.values()].filter((s) => {
    const had = box.get(s.id)
    return !had || all || anew || had.stale || had.short || had.active !== s.active || hits.has(s.id) || [...had.convs.values()].some((c) => c.mark || isUnread(had, c))
  })
  // Those that could not be read come last, the latest at the end, or a few of them would keep the others away for ever.
  todo.sort((a, b) => box.failedIn(a.id) - box.failedIn(b.id) || byTime(b.active, a.active))
  await readAll(todo)

  async function everySpace() {
    const out = []
    let page
    for (let n = 0; n < PAGES; n++) {
      const answer = await ask('spaces', { page })
      // Of an empty list Google leaves `spaces` out.
      if (typeof answer !== 'object' || answer === null || !Array.isArray(answer.spaces ?? [])) throw bad()
      out.push(...(answer.spaces ?? []).map(spaceFrom).filter(Boolean))
      page = typeof answer.nextPageToken === 'string' && answer.nextPageToken ? answer.nextPageToken : undefined
      if (!page) break
    }
    return out
  }

  /** Unread messages that name the person, by space, which may be older than those a look reads. The list does well without them. */
  async function mentions() {
    const out = new Map()
    let answer
    try {
      answer = await ask('mentions')
    } catch (e) {
      if (!ofOne(e) || e.kind === 'network') throw e
      return out
    }
    for (const hit of listOf(answer?.results)) {
      const m = hit?.read === true ? null : messageFrom(hit?.message)
      const id = m && spaceOf(m.raw.name)
      if (!m || !isSpace(id) || !spaces.has(id) || m.user === me || ms(m.at) <= since) continue
      const had = box.get(id)
      const conv = had?.convs.get(spaces.get(id).threaded && m.thread ? m.thread : id)
      if (conv && !after(m.at, conv.asks)) continue
      out.set(id, [...(out.get(id) ?? []), m.raw])
    }
    return out
  }

  async function readAll(list) {
    let row = 0
    const next = list.values()
    const one = async () => {
      for (const space of next) {
        if (stop) return
        const beat = box.beat()
        try {
          box.got(await readSpace(space, box.get(space.id), hits.get(space.id) ?? []), beat)
          row = 0
        } catch (e) {
          // No longer theirs: the next list tells.
          if (e?.kind !== 'notFound' && !ofOne(e)) stop ??= e
          else {
            box.failed(space.id)
            if (e.kind === 'network') lost++
            if (++row >= IN_A_ROW || lost >= IN_A_ROW) stop ??= e
          }
        }
      }
    }
    await Promise.all(Array.from({ length: AT_ONCE }, one))
    if (stop) throw stop
  }

  async function readSpace(s, had, found) {
    const answer = await ask('spaceRead', { space: s.id })
    const read = nanos(answer?.lastReadTime) ? stamp(answer.lastReadTime) : ''
    const unread = had && [...had.convs.values()].some((c) => isUnread(had, c))
    let space = { ...s, read, from: had?.from ?? '', to: had?.to ?? '', short: false, people: had?.people ?? [], convs: had?.convs ?? new Map(), stale: false }
    space.lag = had?.lag
    /** Since when each message was asked for just now, to see what was deleted; null for not. */
    let looked = null
    if (!had || had.stale || had.short || had.active !== s.active || found.length || anew || texts || (all && unread)) {
      const known = had?.to && !had.short && !anew && !texts ? had.to : ''
      const { messages, from, to, short } = await readBack(s, after(known, start) ? known : start)
      if (anew || texts) looked = from
      const raws = [...messages, ...found]
      await named(raws)
      const whole = conversationsOf(space, raws, { me, from, nameOf: (id) => names.of(id) })
      // These go on from what was known: then that counts too.
      const joined = from && had?.to && !after(from, had.to) && after(from, had.from)
      space = { ...space, from: joined ? had.from : from, to: to || space.to, short, convs: whole }
      const met = raws.map(messageFrom).filter((m) => m?.user && !m.bot && m.user !== me)
      space.lag = after(s.active, to) ? ((had?.active === s.active && had.lag) || 0) + 1 : 0
      space.stale = space.lag > 0 && space.lag <= LAG
      space.people = [...new Set([...met.map((m) => m.user), ...space.people])].slice(0, PEOPLE)
    }
    // An unread one that is too old to be shown leaves a hole in what is known of the space.
    const old = [...space.convs.values()].filter((c) => ms(c.last.at) <= since)
    const rest = [...space.convs.values()].filter((c) => ms(c.last.at) > since).sort((a, b) => byTime(b.last.at, a.last.at))
    for (const c of [...old, ...rest.slice(THREADS)]) if (after(c.last.at, space.from)) space.from = c.last.at
    space.convs = new Map(rest.slice(0, THREADS).map((c) => [c.id, { ...c }]))
    for (const conv of space.convs.values()) {
      if (stop) throw stop
      if (conv.id !== s.id) await readThread(space, conv, had?.convs.get(conv.id), looked)
    }
    return space
  }

  /**
   * The messages of a space, the newest first, back to `floor`: { messages, from, to, short }. `from`: they are all since then, '' for all
   * there are; `to`: when the newest came; `short`: this look may ask for no more.
   */
  async function readBack(s, floor) {
    const messages = []
    let page
    for (let n = 1; ; n++) {
      const answer = (await ask('messages', { space: s.id, size: MESSAGES, page })) ?? {}
      if (!Array.isArray(answer.messages ?? [])) throw bad()
      for (const m of answer.messages ?? []) messages.push(m)
      page = typeof answer.nextPageToken === 'string' && answer.nextPageToken ? answer.nextPageToken : undefined
      const times = messages.map((m) => stamp(m?.createTime)).filter(Boolean).sort(byTime)
      const from = page ? (times[0] ?? s.active) : ''
      const done = !after(from, floor) || n >= DEEP
      if (done || more <= 0) return { messages, from, to: times.at(-1) ?? '', short: !done }
      more--
    }
  }

  async function readThread(space, conv, had, looked) {
    if (conv.first === undefined || (looked !== null && conv.first && after(looked, conv.first))) {
      const first = await one('messages', { thread: conv.id, size: 1, oldest: true })
      const raws = listOf(first?.messages)
      await named(raws)
      // Of a thread that began before the person came, or whose first message was deleted, nobody says more.
      const start = conversationsOf({ ...space, convs: new Map() }, raws, { me: '', from: '', nameOf: (id) => names.of(id) }).get(conv.id)
      const mine = messageFrom(raws[0])?.user === me
      if (first) Object.assign(conv, start?.first ? { first: start.first, top: mine ? '' : start.top, title: start.title } : NO_START)
      else {
        conv.top ??= ''
        conv.title ??= ''
        space.stale = true
      }
    }
    if (!conv.reply) return
    if (had?.r !== undefined && had.reply === conv.reply && !had.mark && !isUnread(space, conv) && !anew && !(all && had.r)) return
    const answer = await one('threadRead', { thread: conv.id })
    if (answer) conv.r = threadTime(answer)
    else space.stale = true
  }

  /** A call whose failure costs this thread alone. One that nobody answers is not asked again for the next thread. */
  async function one(name, args) {
    try {
      return await ask(name, args)
    } catch (e) {
      if (e?.kind === 'notFound') return {}
      if (!ofOne(e) || e.kind === 'network') throw e
      return null
    }
  }

  /** Names that the messages do not have. Without them the list is there all the same. */
  async function named(raws) {
    const met = names.learn(raws)
    met.delete(me)
    if (nameless) return
    await names.look(met, ask).catch((e) => {
      if (e?.kind === 'auth' || e?.kind === 'cancelled' || e?.name === 'AccountError') throw e
      nameless ||= e?.kind === 'network'
    })
  }
}
