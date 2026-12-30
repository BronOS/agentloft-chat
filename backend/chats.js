// The opened conversations: what their pages show and what an agent gets, for each one once however many windows show it.
//
// - Each belongs to the account it was opened with: opened by another one the same conversation is another (`keyOf`).
// - Its messages are read when it is opened, again when a look finds something new in it, and with each look while a page shows them,
//   for one that was edited or deleted moves nothing in the list. They are in memory
//   alone, while a page shows them and for some minutes after, so that opening it again or moving it costs nothing. None is ever kept.
// - What is shown stays shown while Google cannot be asked, and the page says why. What the person has no access to any more is gone here at
//   once: a conversation that Google does not give, and all of an account whose sign-in ended, or that is another. One that only left the list,
//   for its age or for many newer ones, is read by its id as before.

import { whyFailed } from './account.js'
import { itemText } from './document.js'
import { spaceOf } from './ids.js'
import { MINUTE } from './limit.js'
import { loadPictures } from './pictures.js'
import { byTime, nanos } from './stamp.js'
import { say } from './words.js'

const KEEP_MS = 10 * MINUTE
const KEEP = 5
/** agentloft keeps a blob for an hour. */
const FRESH_MS = 50 * MINUTE
/** One that could not be read is tried again by itself no sooner. */
const AGAIN_MS = MINUTE
/** An agent waits so long for the messages as they are now. */
const TEXT_MS = 5_000

const GONE = {
  why: 'gone',
  title: 'This conversation is no longer in Google Chat',
  text: 'It was deleted there, or you are no longer in it.',
}
const NOT_IN = {
  signedOut: { why: 'signedOut', title: 'Google Chat is signed out', text: 'Sign in again in Settings › Plugins › Google Chat. Then open this conversation from Inbox once more.' },
  ended: { why: 'ended', title: 'The sign-in to Google Chat ended', text: 'Sign in again in Settings › Plugins › Google Chat. Then this conversation comes back.' },
  other: { why: 'other', title: 'This conversation is from an earlier sign-in', text: 'Google Chat was signed in anew since, maybe with another Google account. Close this, and open the conversation from Inbox again.' },
}
/** Google refuses all of a conversation so, and not only for now. */
const LOST = ['notFound', 'refused', 'scope', 'personal']
const UNLISTED = 'It is no longer in the list, for it is old or many newer ones came. It can be read here and sent to an agent, but not marked.'
/** A mark that is kept here (marking.js), and why. */
const KEPT = {
  read: 'Marked read here. Google Chat still shows it unread: it has one read time for a whole space, and other messages before this one are not read yet.',
  refused: 'Marked read here. Google Chat still shows it unread: it did not take the mark.',
  unread: 'Marked unread here. Google Chat still shows it read: marking it there would make later messages of the space unread too.',
}

/** What a view of a conversation is opened under, at most 200 characters: whose it is, and its id. */
export const keyOf = (owner, id) => `${owner ?? ''}:${id}`
export const fromKey = (key) => ({ owner: key.slice(0, key.indexOf(':')) || null, id: key.slice(key.indexOf(':') + 1) })

export class Chats {
  /** By `keyOf`: { id, owner, doc, trouble, failedAt, loading, stale, read, kept, marking, unmarked, pictures, over, usedAt }. */
  #open = new Map()
  /** The pages, by instance: { key, page, saw }, `saw`: up to when the page has drawn it. */
  #pages = new Map()
  #sweeping
  #o

  /**
   * @param {{ account: import('./account.js').Account, source: () => import('./source.js').Source, time: import('./limit.js').Time,
   *   put: (bytes: Uint8Array, type: string) => Promise<any>,
   *   label: (placement: number, state: { read: boolean, busy: boolean, off: boolean, web: boolean }) => void,
   *   title: (placement: number, title: string) => void }} o `title` is for the view's tab: a conversation's may have words of a message;
   *   `label` is for the buttons in the view's header; `off`: it cannot be marked, for it is not of the account there is or not in the list, or nothing of
   *   it was shown yet that could be read; `web`: Google said where it is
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
    const key = keyOf(owner, id)
    const had = this.#pages.get(page.instance)
    this.#pages.set(page.instance, { key, page, saw: had?.key === key ? had.saw : '' })
    const e = this.#entry(id, owner)
    if ((!e.doc && !e.trouble) || e.stale) void this.#load(e)
    else void this.#pictures(e)
    this.#label(e)
    return this.#head(e)
  }

  /** The page has drawn all there is up to then. */
  saw(page, upTo) {
    const p = this.#pages.get(page.instance)
    if (!p || p.saw === upTo || !nanos(upTo)) return
    p.saw = upTo
    const e = this.#open.get(p.key)
    if (e) this.#label(e)
  }

  /** The person asks for another try. */
  again(id, owner = this.#o.account.owner) {
    const e = this.#open.get(keyOf(owner, id))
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
  async text(id, owner = this.#o.account.owner) {
    const e = this.#open.get(keyOf(owner, id)) ?? this.#entry(id, owner)
    if (this.#notIn(e)) throw new Error(this.#notIn(e).title)
    // Something may have been deleted since it was read, or the person may be in it no longer.
    let giveUp
    const late = new Promise((go) => (giveUp = this.#o.time.after(TEXT_MS, () => go(true))))
    const old = (await Promise.race([this.#load(e), late])) || e.trouble
    giveUp()
    if (!e.doc || this.#notIn(e)) throw new Error(this.#notIn(e)?.title ?? e.trouble?.title ?? 'The conversation could not be read.')
    return `${old ? `(Google Chat could not be asked just now. This is from ${e.readTime}.)\n\n` : ''}${itemText(e.doc)}`
  }

  /**
   * @param {string} id @param {string | null} [owner] @param {number} [placement] @returns {Promise<boolean | null>}
   *
   * Marks it the other way, and as read only up to the newest message its page has drawn: the list, or what is on its way to the page, may
   * have a newer one. `placement`: the view the button was pressed in. Answers what it is now, or null when Google did not
   * do it, which its page then says.
   */
  async mark(id, owner = this.#o.account.owner, placement) {
    const e = this.#open.get(keyOf(owner, id))
    if (!e || e.marking || this.#notIn(e) || !this.#o.source().item(id)) return null
    const read = !this.#isRead(e)
    const upTo = read ? this.#sawIn(e, placement) : undefined
    if (read && !upTo) return null
    e.marking = true
    e.unmarked = null
    this.#label(e)
    const refused = await this.#o.source().mark(id, read, upTo)
    e.marking = false
    if (refused) e.unmarked = { why: 'unmarked', title: `It is not marked ${read ? 'read' : 'unread'}`, text: `${refused.text} Press Mark ${read ? 'read' : 'unread'} to try once more.` }
    this.#follow(e)
    this.#label(e)
    this.#tell(e)
    return refused ? null : this.#isRead(e)
  }

  /** Where Google Chat has it, '' when nobody knows. */
  address(id, owner = this.#o.account.owner) {
    const e = this.#open.get(keyOf(owner, id))
    return e && !this.#notIn(e) ? (this.#o.source().item(id)?.uri ?? e.doc?.uri ?? '') : ''
  }

  // What the source tells

  /** A look has read a space. */
  seen(space) {
    for (const e of this.#open.values()) {
      if (spaceOf(e.id) !== space.id || !(e.doc || e.loading) || this.#notIn(e)) continue
      const item = this.#o.source().item(e.id)
      // While it is read nobody knows whether the answer has it already.
      if (!item || (e.loading || e.id === space.id ? item.active === e.active : item.rev === e.doc.rev)) continue
      e.stale = true
      if (this.#pagesOf(e).length) void this.#load(e)
    }
  }

  /** The list may be another. */
  shown() {
    for (const e of this.#open.values()) {
      if (this.#notIn(e)) continue
      const there = Boolean(this.#o.source().item(e.id))
      // It may be old, or gone from Google Chat: that says it.
      if (e.doc && e.listed && !there && this.#pagesOf(e).length) void this.#load(e)
      e.listed = there
      if (this.#follow(e)) this.#tell(e)
      this.#label(e)
      if ((e.trouble === GONE ? there : e.trouble?.again) && this.#pagesOf(e).length && this.#o.time.steady() - e.failedAt >= AGAIN_MS) void this.#load(e)
    }
  }

  /** A look went well: what a page shows is read again too, unless it just was. It may have left the list. */
  looked() {
    const now = this.#o.time.steady()
    for (const e of this.#open.values()) if (e.doc && now - e.readAt >= AGAIN_MS && !this.#notIn(e) && this.#pagesOf(e).length) void this.#load(e)
  }

  accountChanged() {
    for (const e of this.#open.values()) {
      const not = this.#notIn(e)
      if (not && not.why !== 'waiting') {
        e.over.abort()
        Object.assign(e, { doc: null, trouble: null, unmarked: null, over: new AbortController() })
        e.pictures.clear()
        this.#name(e, 'Conversation')
      } else if (!not && !e.doc && !e.trouble && this.#pagesOf(e).length) void this.#load(e)
      this.#label(e)
      this.#tell(e)
    }
  }

  // Inside

  #entry(id, owner) {
    const key = keyOf(owner, id)
    let e = this.#open.get(key)
    if (!e) {
      e = { key, id, owner, doc: null, trouble: null, readAt: 0, failedAt: 0, loading: null, stale: false, pictures: new Map(), over: new AbortController() }
      this.#open.set(key, e)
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
    if (account.owner !== e.owner) return NOT_IN.other
    return account.signedIn ? null : NOT_IN.ended
  }

  /** Nothing of it is shown or given any more. */
  #lose(e, trouble) {
    Object.assign(e, { doc: null, trouble, failedAt: this.#o.time.steady() })
    e.pictures.clear()
    this.#name(e, 'Conversation')
    this.#tell(e)
  }

  /** Its tab has the words of a thread's first message, which may be others by now, or none. */
  #name(e, title) {
    for (const { page } of this.#pagesOf(e)) this.#o.title(page.placement, title)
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
      e.active = this.#o.source().item(e.id)?.active
      const doc = await this.#o.source().whole(e.id, e.doc)
      if (signal.aborted) return
      if (doc.messages.length) {
        const readTime = `${new Date(this.#o.time.now()).toISOString().slice(0, 16).replace('T', ' ')} UTC`
        Object.assign(e, { doc, readAt: this.#o.time.steady(), readTime, trouble: null })
        // Of one that is not in the list nobody may know a better one than its tab has.
        if (doc.title !== 'Conversation') this.#name(e, doc.title)
      } else this.#lose(e, GONE)
    } catch (err) {
      if (signal.aborted) return
      e.failedAt = this.#o.time.steady()
      e.trouble = err?.kind === 'notFound' ? GONE : wordsFor(whyFailed(err) ?? 'odd')
      if (LOST.includes(err?.kind)) this.#lose(e, e.trouble)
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
    const source = this.#o.source()
    const now = this.#o.time.steady()
    return {
      state: 'ready',
      notice,
      kept: source.isRead && !source.item(e.id) ? UNLISTED : (KEPT[e.kept] ?? ''),
      upTo: e.doc.upTo,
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
    return [...this.#pages.values()].filter((p) => p.key === e.key)
  }

  /** Up to when it was drawn in a view, '' for nothing yet. Of several windows the one that is behind counts. */
  #sawIn(e, placement) {
    const all = this.#pagesOf(e).filter((p) => p.saw && (placement === undefined || p.page.placement === placement))
    return all.map((p) => p.saw).sort(byTime)[0] ?? ''
  }

  #post(e, message) {
    for (const { page } of this.#pagesOf(e)) page.post(message).catch(() => {})
  }

  #tell(e) {
    if (this.#pagesOf(e).length) this.#post(e, { head: this.#head(e) })
  }

  #label(e) {
    const read = this.#isRead(e)
    const state = { read, busy: Boolean(e.marking), web: Boolean(this.address(e.id, e.owner)) }
    for (const { page } of this.#pagesOf(e)) this.#o.label(page.placement, { ...state, off: Boolean(this.#notIn(e)) || !this.#o.source().item(e.id) || (!read && !this.#sawIn(e, page.placement)) })
  }

  /** Lets go of what no page shows: after some minutes, or when there are more than a few. */
  #sweep() {
    const now = this.#o.time.steady()
    const shown = new Set([...this.#pages.values()].map((p) => p.key))
    const idle = [...this.#open.values()].filter((e) => !shown.has(e.key)).sort((a, b) => b.usedAt - a.usedAt)
    for (const e of this.#open.values()) if (shown.has(e.key)) e.usedAt = now
    for (const [i, e] of idle.entries()) {
      if (i < KEEP && now - e.usedAt < KEEP_MS) continue
      e.over.abort()
      this.#open.delete(e.key)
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
