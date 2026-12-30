// A message's text as a tree for the page: { t, a, c } or a string, never HTML. The marks are Google Chat's own
// (https://developers.google.com/workspace/chat/format-messages): *bold*, _italic_, ~struck~, `code`, ```a block```, `* ` and `- ` for a
// list, `> ` for a quote, <address|words>, <users/ID>. What is no mark stays as it is written.
//
// One pass over each line: a text is as long and as odd as its writer likes.

import { visible } from './clean.js'
import { elsewhere, safeHref } from './hosts.js'
import { ALL } from './ids.js'

const MAX_TEXT = 100_000
/** Lists in lists. */
const DEEP = 5
const FENCE = /```([\s\S]*?)```/g
const USER = '(users/[A-Za-z0-9_-]{1,64})'
/** The API writes a mention in either of two ways: seen in November 2026. */
const TOKEN = new RegExp(
  [
    '`([^`\\n]+)`',
    '<(https?:\\/\\/[^|>\\s]{1,2048}|mailto:[^|>\\s]{1,320})(?:\\|([^>\\n]{0,500}))?>',
    `<${USER}>`,
    `<chat-user\\s[^>]{0,40}?data-user="${USER}"[^>]{0,200}>(?:[^<]{0,500}<\\/chat-user>)?`,
    '<customEmojis\\/:?([^>:\\s]{1,200}):?>',
    '<(chat-emoji)\\b[^>]{0,300}>(?:[^<]{0,200}<\\/chat-emoji>)?',
    '(https?:\\/\\/[^\\s<>"]{1,2048})',
  ].join('|'),
  'g',
)

/** A link; its words where it leads to a mail address; null where it leads nowhere a browser may go. */
export function linkTo(address, words) {
  const href = safeHref(address)
  if (!href) return null
  const text = words?.trim() || address
  if (href.startsWith('mailto:')) return text === address ? href.slice(7) : text
  const goes = elsewhere(href, text)
  return { t: 'a', a: { href, ...(goes ? { goes } : {}) }, c: [text] }
}

/** Somebody's name in a text. `me`: it is the person's. */
const mention = (id, nameOf, me) => ({ t: 'span', a: { at: id === me ? 'me' : 'them' }, c: [`@${id === ALL ? 'all' : nameOf(id) || 'somebody'}`] })

/**
 * @param {string} text @param {(id: string) => string} nameOf the name of who is mentioned, '' when nobody knows it
 * @param {string} [me] the person, `users/…`
 */
export function treeOf(text, nameOf, me = '') {
  const s = visible(text.slice(0, MAX_TEXT)).trim()
  const out = []
  let at = 0
  for (const m of s.matchAll(FENCE)) {
    const code = m[1].replace(/^[^\S\n]*\n|\n\s*$/g, '')
    if (!code.trim()) continue
    out.push(...blocks(s.slice(at, m.index)), { t: 'pre', c: [code] })
    at = m.index + m[0].length
  }
  out.push(...blocks(s.slice(at)))
  return out

  /** Lines: quotes, lists, and what is neither. */
  function blocks(part) {
    const nodes = []
    const lines = part.replace(/^\n+|\s+$/g, '').split('\n')
    let plain = []
    const flush = () => {
      if (plain.some((l) => l.trim())) nodes.push({ t: 'p', c: plain.flatMap((l, i) => (i ? [{ t: 'br' }, ...inline(l)] : inline(l))) })
      plain = []
    }
    for (let i = 0; i < lines.length; i++) {
      const quote = /^\s?> ?/
      const item = /^(\s*)[*\-•] +(?=\S)/
      if (quote.test(lines[i])) {
        flush()
        const inner = []
        for (; i < lines.length && quote.test(lines[i]); i++) inner.push(lines[i].replace(quote, ''))
        i--
        nodes.push({ t: 'blockquote', c: inner.flatMap((l, k) => (k ? [{ t: 'br' }, ...inline(l)] : inline(l))) })
      } else if (item.test(lines[i])) {
        flush()
        const items = []
        for (let m; i < lines.length && (m = item.exec(lines[i])); i++) {
          items.push({ deep: Math.min(Math.floor(m[1].replace(/\t/g, '    ').length / 4), DEEP), c: inline(lines[i].slice(m[0].length)) })
        }
        i--
        nodes.push(listFrom(items))
      } else plain.push(lines[i])
    }
    flush()
    return nodes
  }

  function inline(line) {
    // What has an end of its own stands as one character while the marks around it are looked for. `visible` left none of these.
    const held = []
    const hold = (node) => (held.length < 6_000 ? String.fromCharCode(0xe000 + held.push(node) - 1) : null)
    const marked = line.replace(TOKEN, (whole, code, address, words, user, chatUser, emoji, chatEmoji, bare) => {
      if (code !== undefined) return (code.trim() && hold({ t: 'code', c: [code] })) || whole
      if (user ?? chatUser) return hold(mention(user ?? chatUser, nameOf, me)) ?? whole
      if (emoji !== undefined) return hold(`:${emoji}:`) ?? whole
      if (chatEmoji !== undefined) return hold(':emoji:') ?? whole
      if (address !== undefined) return hold(linkTo(address, words) ?? whole) ?? whole
      // A sentence's end is none of the address's, nor is a bracket that was opened before it.
      let end = bare.replace(/[.,;:!?'*_~]+$/, '')
      if (/[)\]]$/.test(end) && !/[([]/.test(end)) end = end.replace(/[)\]]+[.,;:!?'*_~]*$/, '')
      const node = linkTo(end)
      return node && typeof node !== 'string' ? `${hold(node) ?? end}${bare.slice(end.length)}` : whole
    })
    const expand = (s) => s.split(/([\ue000-\uf8ff])/).filter(Boolean).map((x) => (x >= '\ue000' && x <= '\uf8ff' ? held[x.charCodeAt(0) - 0xe000] : x))
    return styled(marked, expand)
  }
}

const MARKS = { '*': 'strong', _: 'em', '~': 's' }
const isWord = (c) => c !== undefined && /[\p{L}\p{N}]/u.test(c)

/** Bold, italic and struck out, each around the others. A mark inside a word is none, nor is one beside a space. */
function styled(s, expand) {
  const ends = { '*': [], _: [], '~': [] }
  for (let i = 1; i < s.length; i++) if (MARKS[s[i]] && !/\s/.test(s[i - 1]) && !isWord(s[i + 1])) ends[s[i]].push(i)
  const next = { '*': 0, _: 0, '~': 0 }
  const out = []
  let from = 0
  for (let i = 0; i < s.length; i++) {
    const c = s[i]
    if (!MARKS[c] || isWord(s[i - 1]) || s[i - 1] === c || s[i + 1] === undefined || /\s/.test(s[i + 1]) || s[i + 1] === c) continue
    const list = ends[c]
    while (next[c] < list.length && list[next[c]] <= i + 1) next[c]++
    const end = list[next[c]]
    if (end === undefined) continue
    out.push(...expand(s.slice(from, i)), { t: MARKS[c], c: styled(s.slice(i + 1, end), expand) })
    i = end
    from = end + 1
  }
  out.push(...expand(s.slice(from)))
  return out
}

function listFrom(items) {
  const build = (deep) => {
    const list = { t: 'ul', c: [] }
    while (items.length && items[0].deep >= deep) {
      if (items[0].deep === deep || !list.c.length) list.c.push({ t: 'li', c: items.shift().c })
      else list.c.at(-1).c.push(build(deep + 1))
    }
    return list
  }
  return build(0)
}
