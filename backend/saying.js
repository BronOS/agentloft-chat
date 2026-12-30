// A message's tree (format.js, cards.js) as text: what an agent gets, and the one line of the list. It is one walk over the tree
// the page is drawn from, so it says what the person sees.

/** Whether the words of a link are its address, so that nothing is hidden: with `https` left out, but no `http`. */
const isWritten = (href, words) => [words, `https://${words}`].some((v) => v === href || `${v}/` === href)

/** Around what is struck out, until all is done. No text of a message has it: `visible` takes it out. */
const STRUCK = '\u0003'

const BLOCK = new Set(['p', 'div'])

/** A writer's own `~~`, which here says that something is struck out. */
export const apart = (text) => text.replace(/~(?=~)/g, '~ ')

/**
 * What is seen as it is. The address behind a link stands after it, a struck out text between `~~`, and `~~` of the
 * writer's own is set apart: `~ ~`. `bare`: the words alone.
 */
export function textOf(nodes, bare = false) {
  const walk = (n, deep, struck) => {
    if (typeof n === 'string') return n
    if (n.t === 'br') return '\n'
    const inner = (n.c ?? []).map((c) => walk(c, n.t === 'ul' ? deep + 1 : deep, struck || n.t === 's')).join('')
    if (n.t === 'li') return `\n${bare ? '' : `${'  '.repeat(deep - 1)}- `}${inner}`
    if (n.t === 'ul') return deep ? inner : `\n${inner}\n`
    if (n.t === 'pre') return `\n${inner}\n`
    if (n.t === 'blockquote') return `\n${bare ? inner : inner.replace(/^/gm, '> ')}\n`
    if (n.t === 's' && !bare && !struck) return `${STRUCK}${inner}${STRUCK}`
    if (n.t === 'a' && !bare) {
      const { href } = n.a
      return isWritten(href, inner.trim()) ? inner : `${inner} <${href.length > 200 ? `${href.slice(0, 200)}…` : href}>`
    }
    return BLOCK.has(n.t) ? `\n${inner}\n` : inner
  }
  const text = nodes
    .map((n) => walk(n, 0, false))
    .join('')
    .replace(/[^\S\n]+$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  return bare ? text : apart(text).replaceAll(STRUCK, '~~')
}
