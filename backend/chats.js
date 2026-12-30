// The opened conversations: what their pages show and what an agent gets, for each one once however many windows show it.
//
// - Its messages are read when it is opened, and again when a look finds something new in it, or the person asks. They are in memory
//   alone, while a page shows them and for some minutes after, so that opening it again or moving it costs nothing. None is ever kept.
// - What is shown stays shown when it can no longer be read, and the page says why. But for one thing: the messages of an account that
//   was signed out, or of another one, are gone here at once.

import { whyFailed } from './account.js'
import { itemText } from './document.js'
import { spaceOf } from './ids.js'
import { MINUTE } from './limit.js'
import { loadPictures } from './pictures.js'
import { say } from './words.js'

const KEEP_MS = 10 * MINUTE
const KEEP = 5
/** agentloft keeps a blob for an hour. */
const FRESH_MS = 50 * MINUTE
/** One that could not be read is tried again by itself no sooner. */
const AGAIN_MS = MINUTE

const GONE = {
  why: 'gone',
  title: 'This conversation is no longer in Google Chat',
  text: 'It was deleted somewhere else, or you are no longer in it.',
}
const NOT_IN = {
  signedOut: { why: 'signedOut', title: 'Google Chat is signed out', text: 'Sign in again in Settings › Plugins › Google Chat. Then open this conversation from Inbox once more.' },
  other: { why: 'other', title: 'This conversation is from an earlier sign-in', text: 'Google Chat was signed in anew since, maybe with another Google account. Close this, and open the conversation from Inbox again.' },
}
/** A mark that is kept here (marking.js), and why. */
const KEPT = {
  read: 'Marked read here. Google Chat still shows it unread: it has one read time for a whole space, and other messages before this one are not read yet.',
  refused: 'Marked read here. Google Chat still shows it unread: it did not take the mark.',
  unread: 'Marked unread here. Google Chat still shows it read: marking it there would make later messages of the space unread too.',
}

export class Chats {
  /** By id: { id, owner, doc, trouble, failedAt, loading, stale, read, kept, marking, unmarked, pictures, over, usedAt }. */
  #open = new Map()
  /** The pages, by instance: { id, page }. */
  #pages = new Map()
  #sweeping
  #o

  /**
   * @param {{ account: import('./account.js').Account, source: () => import('./source.js').Source, time: import('./limit.js').Time,
   *   put: (bytes: Uint8Array, type: string) => Promise<any>,
   *   label: (placement: number, state: { read: boolean, busy: boolean, off: boolean, web: boolean }) => void }} o
   *   `label` is for the buttons in the view's header; `off`: it is not of the account there is, so neither can do its work; `web`:
   *   Google said where it is
   */
  constructor(o) {
    this.#o = o
  }

  // What the view asks

  /** The person opens it: it is read before its page is there. */
  open(id) {
    const e = this.#entry(id, this.#o.account.owner)
    if (e.trouble || !e.doc || e.stale) void this.#load(e)
  }

  /** A page is there, for the conversation and the account its view was opened with. Answers what it shows. */
  hello(page, id, owner) {
    this.#pages.set(page.instance, { id, page })
    const e = this.#entry(id, owner)
    if ((!e.doc && !e.trouble) || e.stale) void this.#load(e)
    else void this.#pictures(e)
    this.#label(e)
    return this.#head(e)
  }

  /** The person asks for another try. */
  again(id) {
    const e = this.#open.get(id)
    if (!e) return
    for (const p of e.pictures.values()) delete p.failed
    void this.#load(e)
  }

  /** The pages there are now, one for each window that shows a view. */
  pagesAre(list) {
    const there = new Set(list.map((p) => p.instance))
    for (const key of this.#pages.keys()) if (!there.has(key)) this.#pages.delete(key)
    this.#sweep()
  }

  /** What an agent gets with the person's notes. */
  async text(id) {
    const e = this.#open.get(id) ?? this.#entry(id, this.#o.account.owner)
    if (this.#notIn(e)) throw new Error(this.#notIn(e).title)
    if (!e.doc) await this.#load(e)
    if (!e.doc || this.#notIn(e)) throw new Error(e.trouble?.title ?? 'The conversation could not be read.')
    return itemText(e.doc)
  }

  /**
   * Marks it the other way, and as read only up to the newest message on the page. Answers what it is now, or null when Google did not
   * do it, which its page then says.
   */
  async mark(id) {
    const e = this.#open.get(id)
    if (!e || e.marking || this.#notIn(e)) return null
    const read = !this.#isRead(e)
    e.marking = true
    e.unmarked = null
    this.#label(e)
    const refused = await this.#o.source().mark(id, read, read ? e.doc?.upTo || undefined : undefined)
    e.marking = false
    if (refused) e.unmarked = { why: 'unmarked', title: `It is not marked ${read ? 'read' : 'unread'}`, text: `${refused.text} Press Mark ${read ? 'read' : 'unread'} to try once more.` }
    this.#follow(e)
    this.#label(e)
    this.#tell(e)
    return refused ? null : this.#isRead(e)
  }

  /** Where Google Chat has it, '' when nobody knows. */
  address(id) {
    const e = this.#open.get(id)
    return e && !this.#notIn(e) ? (this.#o.source().item(id)?.uri ?? e.doc?.uri ?? '') : ''
  }

  // What the source tells

  /** A look has read a space. */
  seen(space) {
    for (const e of this.#open.values()) {
      if (spaceOf(e.id) !== space.id || !e.doc || this.#notIn(e)) continue
      const item = this.#o.source().item(e.id)
      if (!item || (e.id === space.id ? item.active === e.active : item.rev === e.doc.rev)) continue
      e.stale = true
      if (this.#pagesOf(e).length) void this.#load(e)
    }
  }

  /** The list may be another. */
  shown() {
    for (const e of this.#open.values()) {
      if (this.#notIn(e)) continue
      if (this.#follow(e)) this.#tell(e)
      this.#label(e)
      if (e.trouble?.again && this.#pagesOf(e).length && this.#o.time.steady() - e.failedAt >= AGAIN_MS) void this.#load(e)
    }
  }

  accountChanged() {
    for (const e of this.#open.values()) {
      const not = this.#notIn(e)
      if (not && not.why !== 'waiting') {
        e.over.abort()
        Object.assign(e, { doc: null, trouble: null, unmarked: null, over: new AbortController() })
        e.pictures.clear()
      } else if (!not && !e.doc && !e.trouble && this.#pagesOf(e).length) void this.#load(e)
      this.#label(e)
      this.#tell(e)
    }
  }

  // Inside

  #entry(id, owner) {
    let e = this.#open.get(id)
    // Opened for one account, and opened again for another.
    if (e && owner && e.owner !== owner && owner === this.#o.account.owner) {
      e.over.abort()
      this.#open.delete(id)
      e = undefined
    }
    if (!e) {
      e = { id, owner, doc: null, trouble: null, failedAt: 0, loading: null, stale: false, pictures: new Map(), over: new AbortController() }
      this.#open.set(id, e)
      if (!this.#notIn(e)) this.#follow(e)
    }
    e.usedAt = this.#o.time.steady()
    this.#sweep()
    return e
  }

  /** Takes over what the list says of it. Answers whether that is something else now. */
  #follow(e) {
    const item = this.#o.source().item(e.id)
    if (!item || e.marking) return false
    const changed = e.read !== item.read || e.kept !== item.kept
    Object.assign(e, { read: item.read, kept: item.kept })
    return changed
  }

  /** Why nothing of it may be shown: its account is not the one that is signed in. */
  #notIn(e) {
    const { account } = this.#o
    if (account.owner === undefined) return { ...say(account.status().problem?.why), why: 'waiting' }
    if (account.owner === null || !e.owner) return NOT_IN.signedOut
    return account.owner === e.owner ? null : NOT_IN.other
  }

  #load(e) {
    return (e.loading ??= this.#read(e))
  }

  async #read(e) {
    // After what the caller does now.
    await null
    e.stale = false
    e.trouble = e.trouble === GONE ? GONE : null
    this.#tell(e)
    const { signal } = e.over
    try {
      if (this.#notIn(e)) return
      const active = this.#o.source().item(e.id)?.active
      const doc = await this.#o.source().whole(e.id)
      if (signal.aborted) return
      if (doc.messages.length) Object.assign(e, { doc, active, trouble: null })
      else e.trouble = GONE
    } catch (err) {
      if (signal.aborted) return
      e.failedAt = this.#o.time.steady()
      e.trouble = err?.kind === 'notFound' ? GONE : wordsFor(whyFailed(err) ?? 'odd')
    } finally {
      e.loading = null
      if (!signal.aborted) {
        if (e.stale && !e.trouble) void this.#load(e)
        void this.#pictures(e)
      }
      this.#label(e)
      this.#tell(e)
    }
  }

  /** Loads the pictures of the messages that are here, the newest first, while a page shows them. */
  async #pictures(e) {
    if (!e.doc || e.loadingPictures || this.#notIn(e) || !this.#pagesOf(e).length) return
    const now = this.#o.time.steady()
    const all = e.doc.messages.flatMap((m) => m.pictures.map((p) => ({ id: `${m.id}/${p.id}`, file: p.file })))
    const wanted = all.filter(({ id }) => {
      const p = e.pictures.get(id)
      return !p || (p.ref ? now - p.at > FRESH_MS : !p.failed)
    })
    if (!wanted.length) return
    e.loadingPictures = true
    const { signal } = e.over
    const { failed } = await loadPictures(wanted.reverse(), {
      ask: (file, options) => this.#o.source().file(file, options),
      put: this.#o.put,
      signal,
      got: (id, picture) => {
        e.pictures.set(id, { ...picture, at: now })
        this.#post(e, { picture: { id, ...picture } })
      },
    })
    e.loadingPictures = false
    if (signal.aborted) return
    for (const id of failed) e.pictures.set(id, { failed: true })
    this.#tell(e)
    // More than are asked for at a time, or some of a message that came meanwhile.
    if (failed.length < wanted.length) void this.#pictures(e)
  }

  #isRead(e) {
    return this.#o.source().item(e.id)?.read ?? e.read ?? false
  }

  /** What the page draws. */
  #head(e) {
    const not = this.#notIn(e)
    if (not) return { state: not.why === 'waiting' && !not.title ? 'loading' : 'none', notice: not.title ? { ...not, again: false } : null, messages: [] }
    const notice = e.trouble ?? e.unmarked ?? null
    if (!e.doc) return { state: e.loading || !e.trouble ? 'loading' : 'none', notice, messages: [] }
    const { title, place, gap, fresh, messages } = e.doc
    const now = this.#o.time.steady()
    return {
      state: 'ready',
      notice: e.trouble === GONE ? { ...GONE, text: `${GONE.text} Below is what it said when it was last read.` } : notice,
      kept: KEPT[e.kept] ?? '',
      title,
      place,
      gap,
      fresh: this.#isRead(e) ? null : fresh,
      messages: messages.map((m) => ({
        ...m,
        pictures: m.pictures.map(({ id, name }) => {
          const p = e.pictures.get(`${m.id}/${id}`)
          const here = p?.ref && now - p.at <= FRESH_MS
          return { id: `${m.id}/${id}`, name, ...(here ? { ref: p.ref, width: p.width, height: p.height } : {}), ...(p?.failed ? { failed: true } : {}) }
        }),
      })),
    }
  }

  #pagesOf(e) {
    return [...this.#pages.values()].filter((p) => p.id === e.id)
  }

  #post(e, message) {
    for (const { page } of this.#pagesOf(e)) page.post(message).catch(() => {})
  }

  #tell(e) {
    if (this.#pagesOf(e).length) this.#post(e, { head: this.#head(e) })
  }

  #label(e) {
    const state = { read: this.#isRead(e), busy: Boolean(e.marking), off: Boolean(this.#notIn(e)), web: Boolean(this.address(e.id)) }
    for (const { page } of this.#pagesOf(e)) this.#o.label(page.placement, state)
  }

  /** Lets go of what no page shows: after some minutes, or when there are more than a few. */
  #sweep() {
    const now = this.#o.time.steady()
    const shown = new Set([...this.#pages.values()].map((p) => p.id))
    const idle = [...this.#open.values()].filter((e) => !shown.has(e.id)).sort((a, b) => b.usedAt - a.usedAt)
    for (const e of this.#open.values()) if (shown.has(e.id)) e.usedAt = now
    for (const [i, e] of idle.entries()) {
      if (i < KEEP && now - e.usedAt < KEEP_MS) continue
      e.over.abort()
      this.#open.delete(e.id)
    }
    if (!this.#open.size || this.#sweeping) return
    this.#sweeping = this.#o.time.after(KEEP_MS, () => {
      this.#sweeping = undefined
      this.#sweep()
    })
  }
}

/** As the settings page says it. That page has the button for a new sign-in; this one says where it is. */
function wordsFor(why) {
  const words = say(why)
  return words.again ? words : { ...words, text: `${words.text} That is in Settings › Plugins › Google Chat.` }
}
