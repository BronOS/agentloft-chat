// The cards of a Chat app's message as trees for the page: their titles, texts and the links behind their buttons. Pictures of a card
// are on the web, and are left out: whoever made it would learn when it was opened.
//
// https://developers.google.com/workspace/chat/api/reference/rest/v1/cards. A card's text has a few tags of HTML
// (https://developers.google.com/workspace/add-ons/concepts/widgets#text_formatting): those are read here, and any other is dropped.

import { clean, visible } from './clean.js'
import { attrText } from './hosts.js'
import { linkTo } from './format.js'

const CARDS = 10
const WIDGETS = 200
const LONGEST = 20_000
const TAGS = { b: 'strong', strong: 'strong', i: 'em', em: 'em', u: 'u', s: 's', strike: 's', del: 's', code: 'code' }
const TAG = /<(\/?)([a-z]{1,10})\b([^<>]{0,3000})>/gi

const list = (v) => (Array.isArray(v) ? v : [])
const lineBreak = { t: 'br' }

/** A card's text: strings, and the elements above. */
export function wordsOf(html) {
  const s = String(html).slice(0, LONGEST)
  const root = { c: [] }
  const open = [root]
  const say = (text) => {
    const words = visible(attrText(text))
    words.split('\n').forEach((line, i) => {
      if (i) open.at(-1).c.push(lineBreak)
      if (line) open.at(-1).c.push(line)
    })
  }
  let at = 0
  for (const m of s.matchAll(TAG)) {
    say(s.slice(at, m.index))
    at = m.index + m[0].length
    const [, end, name, attributes] = m
    const tag = name.toLowerCase()
    const is = tag === 'a' ? 'a' : TAGS[tag]
    if (tag === 'br' || tag === 'p' || tag === 'li') {
      if (!(end && tag === 'li') && root.c.length) open.at(-1).c.push(lineBreak)
      if (tag === 'li' && !end) open.at(-1).c.push('• ')
    } else if (is && end) {
      const from = open.findLastIndex((n) => n.t === is)
      if (from > 0) open.length = from
    } else if (is && open.length < 20) {
      const node = { t: is, c: [], ...(is === 'a' ? { href: attrText(/\bhref\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(attributes)?.slice(1).find((x) => x !== undefined) ?? '') } : {}) }
      open.at(-1).c.push(node)
      open.push(node)
    }
  }
  say(s.slice(at))
  const linked = (nodes) =>
    nodes.flatMap((n) => {
      if (typeof n === 'string' || !n.c) return [n]
      if (n.t !== 'a') return [{ t: n.t, c: linked(n.c) }]
      const node = linkTo(n.href, flat(n.c))
      return node ? [node] : linked(n.c)
    })
  return linked(root.c)
}
const flat = (nodes) => nodes.map((n) => (typeof n === 'string' ? n : n.c ? flat(n.c) : ' ')).join('')

/** All cards of a message, each { t: 'div', a: { card: true }, c }. */
export function cardsOf(message) {
  const all = [...list(message.cardsV2).map((c) => c?.card), ...list(message.cards)].filter((c) => typeof c === 'object' && c !== null)
  let left = WIDGETS
  const widget = (w, out) => {
    if (typeof w !== 'object' || w === null || left-- <= 0) return
    const line = (...c) => out.push({ t: 'p', c })
    const text = (v) => (typeof v?.text === 'string' ? (v.textSyntax === 'MARKDOWN' ? [visible(v.text.slice(0, LONGEST))] : wordsOf(v.text)) : [])
    if (w.textParagraph) line(...text(w.textParagraph))
    const d = w.decoratedText ?? w.keyValue
    if (typeof d === 'object' && d !== null) {
      const label = clean(d.topLabel ?? d.topLabelText?.text, 200)
      const words = d.contentText ? text(d.contentText) : typeof (d.text ?? d.content) === 'string' ? wordsOf(d.text ?? d.content) : []
      const under = clean(d.bottomLabel ?? d.bottomLabelText?.text, 200)
      if (label || words.length) line(...(label ? [{ t: 'em', c: [`${label}: `] }] : []), ...words, ...(under ? [lineBreak, { t: 'em', c: [under] }] : []))
    }
    for (const item of list(w.grid?.items)) if (clean(item?.title, 200)) line(clean(item.title, 200))
    for (const column of list(w.columns?.columnItems)) for (const inner of list(column?.widgets)) widget(inner, out)
    const buttons = [...list(w.buttonList?.buttons), ...list(w.buttons), d?.button].map((b) => b?.textButton ?? b)
    const links = buttons.map((b) => linkTo(b?.onClick?.openLink?.url, clean(b?.text, 100))).filter((n) => n && typeof n !== 'string')
    if (links.length) line(...links.slice(0, 20).flatMap((n, i) => (i ? ['  ', n] : [n])))
  }
  return all.slice(0, CARDS).flatMap((card) => {
    const c = []
    const title = clean(card.header?.title, 300)
    const under = clean(card.header?.subtitle, 300)
    if (title || under) c.push({ t: 'p', c: [...(title ? [{ t: 'strong', c: [title] }] : []), ...(under ? [...(title ? [lineBreak] : []), under] : [])] })
    for (const section of list(card.sections)) {
      if (clean(section?.header, 300)) c.push({ t: 'p', c: [{ t: 'strong', c: wordsOf(section.header) }] })
      for (const w of list(section?.widgets)) widget(w, c)
    }
    const shown = c.filter((n) => n.c.length)
    return shown.length ? [{ t: 'div', a: { card: true }, c: shown }] : []
  })
}
