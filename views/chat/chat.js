// One conversation, the oldest message first and opened at the newest. The backend (chats.js) says what there is; the page draws a
// message once and keeps it, so that the scroll place and the person's notes stay when another one comes.

import { takeTextNotes, view } from '/sdk/1/view.js'
import { draw, goesOn, initials } from './draw.js'
import { link } from './links.js'

const $ = (id) => document.getElementById(id)
const el = (tag, className = '', text = '') => Object.assign(document.createElement(tag), { className, textContent: text })

await view.ready
const { chat, account } = view.params ?? {}
/** By id: { box, says, pictures }, `says` what it was drawn from. */
const messages = new Map()
let first = true

// ---- what the backend says -------------------------------------------------------------------------------------------------

function show(head) {
  // Read anew, as after the backend was started again: what is here stays until it is there.
  if (head.state === 'loading' && messages.size) return
  tell(head)
  $('chat').hidden = $('last').hidden = head.state !== 'ready'
  $('kept').textContent = head.state === 'ready' ? head.kept : ''
  if (head.state !== 'ready') {
    // Not to be shown any more, or not there yet.
    $('messages').replaceChildren()
    $('title').textContent = $('place').textContent = ''
    $('news').replaceChildren()
    messages.clear()
    first = true
    saw = below = ''
    return
  }
  if ($('title').textContent !== head.title) $('title').textContent = head.title
  $('place').textContent = head.place ? `In ${head.place}` : ''
  const came = write(head)
  if (first) stays = true
  if (stays) toEnd()
  else if (came) news(came)
  first = false
  below = head.upTo
  see()
  // The backend may have started anew, and not know it any more.
  report()
}

/** What Mark read is about: up to when the person had it before them, and what is on the page and may still be below. */
let saw = ''
let below = ''
const report = () => saw && view.post({ chat, do: 'saw', upTo: saw }).catch(() => {})
function see() {
  const last = $('messages').lastElementChild
  if (below === saw || !(stays || (last && last.getBoundingClientRect().top < innerHeight))) return
  saw = below
  $('news').replaceChildren()
  report()
}

function tell({ state, notice }) {
  $('notice').hidden = !notice
  if (notice) {
    $('notice').dataset.tone = notice.tone ?? 'warn'
    $('notice-title').textContent = notice.title
    $('notice-text').textContent = notice.text
    $('notice-actions').hidden = !notice.again
  }
  $('waiting').hidden = state !== 'loading'
  $('waiting').textContent = 'Reading the conversation from Google Chat…'
}

$('again').addEventListener('click', () => view.post({ chat, account, do: 'again' }).catch(() => {}))

/** The messages, with a line for each day and for what is left out. Answers the newest one that came since, by somebody else. */
function write({ messages: list, gap, fresh }) {
  const box = $('messages')
  for (const [id, m] of messages) {
    if (list.some((x) => x.id === id)) continue
    m.box.remove()
    messages.delete(id)
  }
  for (const line of box.querySelectorAll('.day, .aside, .fresh')) line.remove()
  let came = null
  let at = null
  const put = (node) => {
    const next = at ? at.nextSibling : box.firstChild
    // One that stands where it belongs is not touched: a selection in it would go.
    if (next !== node) box.insertBefore(node, next)
    at = node
  }
  if (gap === 'top') put(el('p', 'aside', 'Earlier messages are in Google Chat.'))
  let day = ''
  let before = null
  for (const [i, m] of list.entries()) {
    if (gap === 'first' && i === 1) {
      put(el('p', 'aside', 'Some messages in between are left out here. They are in Google Chat.'))
      before = null
    }
    // Before the day, when the new ones start with one.
    if (m.id === fresh) {
      put(el('p', 'fresh', 'New'))
      before = null
    }
    const date = dayOf(m.time)
    if (date !== day) {
      put(el('h2', 'day', date))
      day = date
      before = null
    }
    const { pictures, ...said } = m
    const on = goesOn(before, m)
    const says = JSON.stringify([said, pictures.map((p) => p.id), on])
    const had = messages.get(m.id)
    if (had?.says !== says) {
      const made = { ...message(m, on), says }
      if (had) had.box.replaceWith(made.box)
      messages.set(m.id, made)
      if (!had && !m.mine) came = m
    }
    const { box: one, places } = messages.get(m.id)
    put(one)
    for (const p of pictures) picture(places.get(p.id), p)
    before = m
  }
  return came
}

// ---- a message ---------------------------------------------------------------------------------------------------------------

const DAY = 86_400_000
const midnight = (at) => new Date(at.getFullYear(), at.getMonth(), at.getDate())
function dayOf(time) {
  const at = new Date(time)
  const days = Math.round((midnight(new Date()) - midnight(at)) / DAY)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return at.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', ...(days < 300 ? {} : { year: 'numeric' }) })
}
const clock = (time) => new Date(time).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })

function message(m, on) {
  const box = el('article', `bub${m.mine ? ' mine' : ''}${on ? ' on' : ''}`)
  box.setAttribute('aria-label', `${m.mine ? 'You' : m.who}, ${clock(m.time)}`)
  const head = el('header')
  if (!on) head.append(el('b', '', m.mine ? 'You' : m.who))
  if (m.app && !on) head.append(el('span', 'app', 'App'))
  const time = el('time', '', clock(m.time))
  time.dateTime = m.time
  time.title = new Date(m.time).toLocaleString()
  head.append(time)
  if (m.edited) head.append(el('span', '', 'Edited'))
  const body = el('div', 'body')
  const places = new Map()
  if (m.deleted) body.append(el('p', 'gone', 'This message was deleted.'))
  if (m.quote) {
    const quote = el('blockquote', 'quoted')
    if (m.quote.who) quote.append(el('b', '', m.quote.who), ' ')
    quote.append(m.quote.text)
    body.append(quote)
  }
  body.append(draw(m.tree, link))
  for (const p of m.pictures) {
    const place = el('div', 'pic', p.name)
    body.append(place)
    places.set(p.id, place)
  }
  if (m.files.length || m.more) body.append(files(m.files, m.more))
  if (!body.childNodes.length) body.append(el('p', 'gone', 'This message has no text.'))
  if (!m.mine && !on) {
    // The name is beside it, and says it.
    const av = el('span', 'av')
    av.dataset.initials = initials(m.who)
    av.setAttribute('aria-hidden', 'true')
    box.append(av)
  }
  box.append(head, body)
  return { box, places }
}

function files(list, more) {
  const out = el('ul', 'files')
  out.setAttribute('aria-label', 'Attached')
  out.title = 'To open a file, use Open in Google Chat above.'
  for (const f of list) {
    const li = el('li', '', f.name)
    if (f.drive) li.append(el('span', '', 'Google Drive'))
    out.append(li)
  }
  if (more) out.append(el('li', '', `and ${more} more`))
  return out
}

/** A picture in its place, once it is here. */
function picture(place, { name, ref, width, height, failed }) {
  if (!place || place.dataset.done) return
  if (failed) place.textContent = `${name} could not be shown.`
  if (!ref) return
  place.dataset.done = ''
  // Its size is known before its bytes are drawn, so nothing below it moves twice.
  const img = Object.assign(el('img'), { alt: name, title: name, width, height, decoding: 'async', draggable: false, src: view.blobUrl(ref) })
  place.replaceChildren(img)
}

// ---- the newest one ------------------------------------------------------------------------------------------------------------

const atEnd = () => innerHeight + scrollY >= document.documentElement.scrollHeight - 60
/** Whether the page stays at its end while it grows, as pictures come or the view gets another size: until the person scrolls away. */
let stays = true
let put = -1
/** The end of the conversation, or the beginning of its last message when that is higher than the page. */
function toEnd() {
  const last = $('messages').lastElementChild
  if (!last || !innerHeight) return
  if (last.offsetHeight > innerHeight - 80) last.scrollIntoView({ block: 'start', behavior: 'instant' })
  else scrollTo({ top: document.documentElement.scrollHeight, behavior: 'instant' })
  put = scrollY
}
addEventListener('scroll', () => {
  stays = atEnd() || Math.abs(scrollY - put) < 2
  if (atEnd()) $('news').replaceChildren()
  see()
}, { passive: true })
addEventListener('resize', () => stays && toEnd())
new ResizeObserver(() => stays && toEnd()).observe($('chat'))

/** Shows a message, and takes the keyboard to it: Tab goes on from there. */
function goTo(box) {
  if (!box) return
  box.tabIndex = -1
  box.focus({ preventScroll: true })
  box.scrollIntoView({ block: 'start', behavior: 'instant' })
}
$('last').addEventListener('click', () => goTo([...$('messages').querySelectorAll('article')].at(-1)))

/** One came while the person reads further up. Nothing moves by itself. */
function news(m) {
  const button = (text, className, press) => {
    const b = Object.assign(el('button', className, text), { type: 'button' })
    b.addEventListener('click', () => (press(), $('news').replaceChildren()))
    return b
  }
  const go = button('Show it', 'al-small', () => goTo(messages.get(m.id)?.box))
  $('news').replaceChildren(el('span', '', `A new message from ${m.who}`), go, button('Dismiss', 'al-small al-ghost', () => {}))
}

// ---- the start ---------------------------------------------------------------------------------------------------------------

view.onMessage((message) => {
  if (message?.head) show(message.head)
  const p = message?.picture
  const place = p && [...messages.values()].map((m) => m.places.get(p.id)).find(Boolean)
  if (place) picture(place, { ...p, name: place.textContent })
})
const hello = async () => {
  const head = await view.request({ do: 'hello', chat, account }).catch(() => null)
  if (head) show(head)
}
view.onReconnect(hello)
tell({ state: 'loading', notice: null })
takeTextNotes($('chat'))
await hello()
