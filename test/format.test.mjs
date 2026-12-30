// What a stranger wrote, as a tree and as text: Google Chat's own marks (format.js), cards (cards.js) and links (hosts.js).
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cardsOf } from '../backend/cards.js'
import { treeOf } from '../backend/format.js'
import { textOf } from '../backend/saying.js'

const NAMES = { 'users/2': 'Dana Wells' }
const tree = (text) => treeOf(text, (id) => NAMES[id] ?? '', 'users/1')
/** Short, to read: `strong[a]`. */
const flat = (nodes) => nodes.map((n) => (typeof n === 'string' ? n : `${n.t}${n.a ? `(${Object.entries(n.a).map(([k, v]) => `${k}=${v}`)})` : ''}[${flat(n.c ?? [])}]`)).join('')
const of = (text) => flat(tree(text))

test('Google Chat’s marks', () => {
  for (const [text, want] of [
    ['hello', 'p[hello]'],
    ['*bold* _it_ ~no~ `x*y*`', 'p[strong[bold] em[it] s[no] code[x*y*]]'],
    ['*bold _and it_*', 'p[strong[bold em[and it]]]'],
    ['2*3*4 and snake_case_name', 'p[2*3*4 and snake_case_name]'],
    ['* not bold*', 'ul[li[not bold*]]'],
    ['* one\n* two\n    * deep\n* three', 'ul[li[one]li[twoul[li[deep]]]li[three]]'],
    ['a\nb\n\nc', 'p[abr[]bbr[]br[]c]'],
    ['> said\nI say', 'blockquote[said]p[I say]'],
    ['```\nlet *a* = 1\n```after', 'pre[let *a* = 1]p[after]'],
    ['<users/2> and <users/1>, <users/all>', 'p[span(at=them)[@Dana Wells] and span(at=me)[@somebody], span(at=them)[@all]]'],
    ['<b>no</b> & &amp;', 'p[<b>no</b> & &amp;]'],
  ]) assert.equal(of(text), want, text)
})

test('links: their words, where they go when the words say otherwise, and none that a browser may not follow', () => {
  for (const [text, want] of [
    ['see https://harbor.example/a, now', 'p[see a(href=https://harbor.example/a)[https://harbor.example/a], now]'],
    ['(https://harbor.example/a)', 'p[(a(href=https://harbor.example/a)[https://harbor.example/a])]'],
    ['<https://harbor.example/a|the plan>', 'p[a(href=https://harbor.example/a)[the plan]]'],
    ['<https://evil.example/|https://bank.example>', 'p[a(href=https://evil.example/,goes=evil.example)[https://bank.example]]'],
    ['<mailto:tom@harbor.example|tom@harbor.example>', 'p[tom@harbor.example]'],
    // Another part of a site may be somebody else's.
    ['<https://preview.harbor.example/|harbor.example>', 'p[a(href=https://preview.harbor.example/,goes=preview.harbor.example)[harbor.example]]'],
    ['<https://www.harbor.example/a|harbor.example>', 'p[a(href=https://www.harbor.example/a)[harbor.example]]'],
    // Words that are a whole address are held against all of it.
    ['<https://docs.example/d/evil/edit?x=1|https://docs.example/d/plan>', 'p[a(href=https://docs.example/d/evil/edit?x=1,goes=docs.example/d/evil/edit?x=1)[https://docs.example/d/plan]]'],
    ['<https://docs.example/d/evil|docs.example/d/plan>', 'p[a(href=https://docs.example/d/evil,goes=docs.example/d/evil)[docs.example/d/plan]]'],
    ['<https://docs.example/d/plan#b|https://docs.example/d/plan#a>', 'p[a(href=https://docs.example/d/plan#b,goes=docs.example/d/plan#b)[https://docs.example/d/plan#a]]'],
    ['<https://www.docs.example/d/plan/|https://docs.example/d/plan>', 'p[a(href=https://www.docs.example/d/plan/)[https://docs.example/d/plan]]'],
    ['<https://docs.example/d/evil|the plan on docs.example>', 'p[a(href=https://docs.example/d/evil)[the plan on docs.example]]'],
    // Refused, and nothing of what was written is lost.
    ['<https://good.example@evil.example/|good.example>', 'p[<https://good.example@evil.example/|good.example>]'],
    ['<javascript:alert(1)|press>', 'p[<javascript:alert(1)|press>]'],
    ['https://a:b@evil.example/', 'p[https://a:b@evil.example/]'],
  ]) assert.equal(of(text), want, text)
})

test('a card: its words and links, without its pictures', () => {
  const card = (widgets, header) => cardsOf({ cardsV2: [{ card: { header, sections: [{ header: 'Part', widgets }] } }] })
  const got = card(
    [
      { textParagraph: { text: 'It <b>failed</b>.<br><a href="https://ci.harbor.example/1">the log</a> <script>x</script>' } },
      { decoratedText: { topLabel: 'Step', text: 'tests' } },
      { image: { imageUrl: 'https://evil.example/count.png', altText: 'x' } },
      { buttonList: { buttons: [{ text: 'Open', onClick: { openLink: { url: 'https://ci.harbor.example/' } } }, { text: 'Bad', onClick: { openLink: { url: 'javascript:x' } } }] } },
    ],
    { title: 'Build 812', subtitle: 'main', imageUrl: 'https://evil.example/a.png' },
  )
  const said = flat(got)
  assert.match(said, /^div\(card=true\)\[p\[strong\[Build 812\]br\[\]main\]/)
  assert.match(said, /It strong\[failed\]\.br\[\]a\(href=https:\/\/ci\.harbor\.example\/1\)\[the log\]/)
  assert.match(said, /em\[Step: \]tests/)
  assert.match(said, /\[Open\]/)
  assert.doesNotMatch(said, /evil|script|javascript|Bad/)
  assert.match(textOf(got), /Build 812\nmain[\s\S]*the log <https:\/\/ci\.harbor\.example\/1>/)
  for (const odd of [{}, { cardsV2: null }, { cardsV2: [null, { card: 7 }, { card: { sections: [null, { widgets: [null, 7, {}] }] } }] }, { cards: 'x' }]) assert.deepEqual(cardsOf(odd), [])
})

test('text for an agent: marks, lists and where links go stay readable', () => {
  assert.equal(textOf(tree('*Do* it for ~400~ 350:\n* one\n    * deep\n* two\n> old\n`x`')), 'Do it for ~~400~~ 350:\n\n- one\n  - deep\n- two\n\n> old\n\nx')
  for (const [text, want] of [
    // Only what is struck out has the marks for it.
    ['~~paid~~ ~~~ *~*~ ~so~', '~ ~paid~ ~ ~ ~ ~ ~ ~ ~~so~~'],
    ['<https://harbor.example/a|the plan>', 'the plan <https://harbor.example/a>'],
    // Only what the words say in full is left out: `http` is another address.
    ['<http://harbor.example/a|https://harbor.example/a>', 'https://harbor.example/a <http://harbor.example/a>'],
    ['<http://harbor.example/a|harbor.example/a>', 'harbor.example/a <http://harbor.example/a>'],
    ['<https://harbor.example/a|harbor.example/a>', 'harbor.example/a'],
    ['https://harbor.example/', 'https://harbor.example/'],
    ['https://harbor.example', 'https://harbor.example'],
  ]) assert.equal(textOf(tree(text)), want)
})

test('only known elements, no control characters, and no text that takes long', { timeout: 10_000 }, () => {
  const TAGS = new Set('p br strong em s u code pre ul li blockquote a span div'.split(' '))
  const pieces = ['*', '_', '~', '`', '```', '\n', '* ', '    * ', '> ', '<', '>', '|', '<users/2>', '<users/9', 'https://a.example/', '<https://b.example|', 'x', ' ', '\u202e', '\ue000', '\uf8ff', '\u0000', '<chat-emoji', '👋']
  let seed = 7
  const next = (n) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % n
  const look = (nodes) => {
    for (const n of nodes) {
      if (typeof n === 'string') assert.doesNotMatch(n, /[\u0000-\u0008\u202a-\u202e\ue000-\uf8ff]/)
      else {
        assert.ok(TAGS.has(n?.t), JSON.stringify(n))
        if (n.a?.href) assert.match(n.a.href, /^https?:\/\//)
        look(n.c ?? [])
      }
    }
  }
  for (let i = 0; i < 4_000; i++) {
    const text = Array.from({ length: 1 + next(24) }, () => pieces[next(pieces.length)]).join('')
    const got = tree(text)
    look(got)
    assert.equal(typeof textOf(got), 'string')
  }
  for (const one of ['*a', '_*~', '<https://a.example|', '<chat-user ', '> ', '* \n', '`', '```', '(((https://a.example', '<b>', '&#']) {
    const from = performance.now()
    textOf(tree(one.repeat(100_000 / one.length)))
    cardsOf({ cardsV2: [{ card: { sections: [{ widgets: [{ textParagraph: { text: one.repeat(30_000) } }] }] } }] })
    assert.ok(performance.now() - from < 1_500, `${one}: ${performance.now() - from} ms`)
  }
})
