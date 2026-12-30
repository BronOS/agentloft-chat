// A message's tree (backend/format.js, backend/cards.js) as elements, made one by one: only what is listed here, no attribute as it
// was sent, and never a text as HTML.

const TAGS = new Set('p br strong em s u code pre ul li blockquote'.split(' '))

/** Whether the one of the message before goes on, so that their name stands once: by who Google says it is, for a name is anybody's. */
export const goesOn = (before, m) =>
  Boolean(before?.by) && before.by === m.by && before.app === m.app && before.who === m.who && new Date(m.time) - new Date(before.time) < 5 * 60_000

/**
 * @param {any[]} nodes @param {(el: HTMLElement, href: string) => void} link gives an element that leads somewhere its keys
 * @returns {DocumentFragment}
 */
export function draw(nodes, link, doc = document) {
  const into = (parent, list, depth) => {
    for (const n of Array.isArray(list) ? list : []) {
      if (typeof n === 'string') parent.append(n)
      else if (depth < 50) parent.append(one(n ?? {}, depth))
    }
    return parent
  }
  const one = ({ t, a, c }, depth) => {
    const el = doc.createElement(TAGS.has(t) ? t : t === 'div' ? 'div' : 'span')
    if (t === 'div') el.className = 'card'
    if (t === 'span') el.className = a?.at === 'me' ? 'at me' : 'at'
    if (t === 'a' && typeof a?.href === 'string' && /^(https?:\/\/|mailto:)/.test(a.href)) {
      // Without `href` a browser can neither look it up beforehand, nor follow it by itself, nor drag it out.
      el.setAttribute('role', 'link')
      el.tabIndex = 0
      if (typeof a.goes === 'string') el.dataset.goes = a.goes
      link(el, a.href)
    }
    return t === 'br' ? el : into(el, c, depth + 1)
  }
  return into(doc.createDocumentFragment(), nodes, 0)
}
