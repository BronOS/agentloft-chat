// The page's own look at a tree: what is not listed there is not made, should the backend ever let it through.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { draw, goesOn, initials } from '../views/chat/draw.js'

/** As much of a document as draw.js uses. It has no way to take HTML. */
class El {
  dataset = {}
  attrs = {}
  kids = []
  constructor(tag) {
    this.tag = tag
  }
  append(...kids) {
    this.kids.push(...kids)
  }
  setAttribute(k, v) {
    this.attrs[k] = v
  }
}
const doc = { createElement: (t) => new El(t), createDocumentFragment: () => new El('#') }
const drawn = (tree) => {
  const links = []
  return { kids: draw(tree, (_, href) => links.push(href), doc).kids, links }
}

test('elements and attributes that are not listed are not made, and their words stay', () => {
  for (const t of ['script', 'style', 'iframe', 'img', 'svg', 'form', 'input', 'P', 'constructor', '__proto__', '', null, 7]) {
    const [el] = drawn([{ t, a: { id: 'chat', src: 'x', onclick: 'x', style: 'x' }, c: ['x'] }]).kids
    assert.deepEqual([el.tag, el.attrs, el.id, el.kids], ['span', {}, undefined, ['x']], String(t))
  }
  const [p] = drawn([{ t: 'p', a: { class: 'strip', href: 'https://a.example/' }, c: ['t'] }]).kids
  assert.deepEqual([p.tag, p.attrs, p.className, p.dataset], ['p', {}, undefined, {}])
})

test('a link has no address a browser would find, and only one that a person may follow', () => {
  const { kids, links } = drawn([{ t: 'a', a: { href: 'https://a.example/', goes: 'a.example' }, c: ['x'] }, { t: 'a', a: { href: 'mailto:a@b.example' }, c: ['m'] }])
  assert.deepEqual(kids.map((k) => [k.tag, k.attrs, k.tabIndex, k.dataset]), [['span', { role: 'link' }, 0, { goes: 'a.example' }], ['span', { role: 'link' }, 0, {}]])
  assert.deepEqual(links, ['https://a.example/', 'mailto:a@b.example'])
  for (const href of ['javascript:x', 'data:text/html,x', '//a.example', ' https://a.example', 'file:///x', 7, null, undefined]) {
    const bad = drawn([{ t: 'a', a: { href }, c: ['x'] }])
    assert.deepEqual([bad.links, bad.kids[0].attrs, bad.kids[0].kids], [[], {}, ['x']], String(href))
  }
})

test('no tree breaks it, however deep or odd', () => {
  let deep = ['x']
  for (let i = 0; i < 5_000; i++) deep = [{ t: 'blockquote', c: deep }]
  assert.equal(drawn(deep).kids.length, 1)
  for (const odd of [null, 7, 'x', [null], [undefined, 7, {}], [{ t: 'p', c: 7 }]]) assert.ok(drawn(odd))
})

test('a name stands once for messages of one sender in five minutes: a namesake, an app and one nobody knows have their own', () => {
  const m = (more, minute = 0) => ({ by: 'users/2', app: false, who: 'Dana Wells', time: `2026-12-28T12:0${minute}:00.000Z`, ...more })
  assert.equal(goesOn(m(), m({}, 4)), true)
  for (const [before, next] of [[null, m()], [m(), m({}, 6)], [m(), m({ by: 'users/9' })], [m(), m({ by: 'users/9', app: true })], [m(), m({ app: true })], [m({ by: '' }), m({ by: '' })], [m(), m({ by: '' })]]) assert.equal(goesOn(before, next), false)
})

test('initials of any name: its first and last word, one letter where there are no capitals, whole signs only', () => {
  for (const [name, want] of [
    ['Dana Wells', 'DW'], ['dana wells', 'DW'], ['Dana Maria van der Wells', 'DW'], ['Dana', 'D'], ['  Dana   Wells ', 'DW'], ['Build Bot 2', 'B2'],
    ['🦊 Dana Wells', 'DW'], ['Dana 🦊', 'D'], ['🦊Dana (Sales)', 'DS'], ['"Dana" \'Wells\'', 'DW'], ['élodie Šimek', 'ÉŠ'], ['e\u0301lodie', 'É'], ['Олег Петров', 'ОП'],
    ['李小龍', '李'], ['山田 太郎', '山'], ['김 민수', '김'], ['محمد علي', 'م'], ['דנה לוי', 'ד'], ['გიორგი ბერიძე', 'გ'], ['Dana 李', 'D'], ['ßeta Wells', 'ß'],
    ['क्षमा शर्मा', 'क्ष'], ['𠮷野 家', '𠮷'], ['𝒟ana', '𝒟'], ['𐐨𐐩 𐐪', '𐐀𐐂'],
    ['🦊', '🦊'], ['👩‍👩‍👧 👍🏽', '👩‍👩‍👧'], ['🇩🇪🇫🇷', '🇩🇪'], ['', '?'], [' \n', '?'], ['...', '?'], ['\u202e\u200b', '?'], ['\ud83d', '?'],
    [`D${'\u0335'.repeat(500)}`, `D${'\u0335'.repeat(3)}`],
  ]) {
    const got = initials(name)
    assert.equal(got, want, JSON.stringify(name))
    assert.ok(got.isWellFormed())
  }
})
