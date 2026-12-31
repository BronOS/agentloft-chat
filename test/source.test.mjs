// The source over the stand-in Google Chat (testkit/google/chat.js), followed by a reader as Inbox follows it.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Chat, json, no } from '../testkit/google/chat.js'
import { planOf } from '../backend/marking.js'
import { ID } from './rig.mjs'
import { DAY, gate, MINUTE, START, world } from './world.mjs'

const limit = { timeout: 20_000 }
const [DANA, MAREK, LENA] = ['users/2', 'users/3', 'users/4']
const google = () => Object.assign(new Chat(), { people: { [DANA]: 'Dana Wells', [MAREK]: 'Marek Novak', [LENA]: 'Lena Fischer' }, now: () => START })
const from = async (g, o) => {
  const w = world({ google: g, ...o })
  await w.begin()
  return w
}
const ids = (w) => [...w.reader.items.keys()].map((i) => i.replace('spaces/', '')).sort()
const item = (w, id) => w.item(`spaces/${id}`)
const mark = (w, read, ...list) => {
  const done = w.source.setRead({ ids: list.map((i) => `spaces/${i}`), read })
  return w.settle().then(() => done)
}

test('conversations: a direct message, a group chat, a space without threads, and each thread of one that has them', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: DANA, ago: 90, text: 'old' }, { from: DANA, ago: 5, text: 'call me?' }, { from: DANA, ago: 4, text: 'please', thread: 'x1', reply: true }] })
  g.space({ id: 'GR', type: 'GROUP_CHAT', read: 1, messages: [{ from: MAREK, ago: 30, text: 'lunch?' }, { from: LENA, ago: 20, text: 'yes' }] })
  g.space({ id: 'FLAT', title: 'Alerts', threaded: false, messages: [{ from: 'users/9', app: 'Build Bot', ago: 8, text: 'failed' }] })
  g.space({ id: 'OPS', title: 'Backend', read: 40, seen: { a: 15 }, messages: [
    { id: 'a', from: MAREK, ago: 50, text: 'staging is *down*' },
    { from: 'me', ago: 20, text: 'looking', thread: 'a' },
    { id: 'r', from: MAREK, ago: 10, text: 'it is back', thread: 'a' },
    { id: 'b', from: LENA, ago: 30, text: '<users/1> a review?', mentions: ['me'] },
    { id: 'c', from: LENA, ago: 45, text: '<users/all> hello all', mentions: ['all'] },
    { id: 'mine', from: 'me', ago: 3, text: 'only mine' },
  ] })
  g.space({ id: 'EMPTY', title: 'Nothing here' })
  const w = await from(g)
  assert.deepEqual([w.reader.state.state, w.reader.state.text], ['ok', ''])
  assert.deepEqual(ids(w), ['DM', 'FLAT', 'GR', 'OPS/threads/a', 'OPS/threads/b', 'OPS/threads/c'])
  const { rev, time, ...dm } = item(w, 'DM')
  assert.deepEqual(dm, { id: 'spaces/DM', title: 'Direct message', read: false, preview: 'please', from: { name: 'Dana Wells' }, to: 'direct', place: 'Direct message' })
  assert.deepEqual([time, typeof rev], ['2026-12-28T11:56:00.000Z', 'string'])
  const gr = item(w, 'GR')
  assert.deepEqual([gr.title, gr.read, gr.to, gr.place, gr.from.name], ['Lena Fischer, Marek Novak', true, 'group', 'Group chat', 'Lena Fischer'])
  assert.deepEqual([item(w, 'FLAT').title, item(w, 'FLAT').from.name, item(w, 'FLAT').read], ['Alerts', 'Build Bot', false])
  const a = item(w, 'OPS/threads/a')
  assert.deepEqual([a.title, a.preview, a.from.name, a.place, a.read, a.mentionsMe], ['Backend: staging is down', 'it is back', 'Marek Novak', 'Backend', false, undefined])
  // By name alone: @all is none.
  assert.deepEqual([item(w, 'OPS/threads/b').mentionsMe, item(w, 'OPS/threads/c').mentionsMe], [true, undefined])
  assert.deepEqual([item(w, 'OPS/threads/b').read, item(w, 'OPS/threads/c').read], [false, true])
  assert.equal(w.count('people'), 0, 'the messages had the names')
})

test('a reply is unread for who follows the thread, or is named in it, as in Google Chat itself', limit, async () => {
  const g = google()
  g.space({ id: 'OPS', title: 'Backend', read: 20, seen: { followed: 15 }, messages: [
    ...['followed', 'other', 'named'].map((id) => ({ id, from: MAREK, ago: 50, text: id })),
    { from: LENA, ago: 10, text: 'news', thread: 'followed' },
    { from: LENA, ago: 9, text: 'news', thread: 'other' },
    { from: LENA, ago: 8, text: '<users/1> look', thread: 'named', mentions: ['me'] },
  ] })
  const w = await from(g)
  assert.deepEqual(['followed', 'other', 'named'].map((t) => item(w, `OPS/threads/${t}`).read), [false, true, false])
})

test('the rev is of the last message of somebody else: not of the person’s own, an edit or a deletion of an older one', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 30, messages: [{ id: 'one', from: DANA, ago: 20, text: 'hi' }, { id: 'two', from: DANA, ago: 19, text: 'there' }] })
  const w = await from(g)
  const { rev } = item(w, 'DM')
  g.say('DM', { from: 'me', ago: 0, text: 'hello' })
  await w.pass(3 * MINUTE)
  assert.deepEqual([item(w, 'DM').rev, item(w, 'DM').preview], [rev, 'there'])
  g.say('DM', { from: DANA, ago: 0, text: 'one more' })
  await w.pass(3 * MINUTE)
  assert.notEqual(item(w, 'DM').rev, rev)
  assert.equal(item(w, 'DM').preview, 'one more')
})

test('how far back: read ones by the setting, unread ones for 30 days; no message is asked for again', limit, async () => {
  const g = google()
  const days = (n) => (n * DAY) / MINUTE
  for (const [id, ago, read] of [['r2', 2, 1], ['r5', 5, 1], ['u20', 20, null], ['u40', 40, null]]) g.space({ id, type: 'DIRECT_MESSAGE', read, messages: [{ from: DANA, ago: days(ago), text: id }] })
  const w = await from(g, { values: { days: '3' } })
  assert.deepEqual(ids(w), ['r2', 'u20'])
  assert.equal(w.source.describe().scope, 'Unread chats, and read ones of the last 3 days')
  const n = w.count('messages')
  w.set({ days: '7' })
  await w.settle()
  assert.deepEqual([ids(w), w.count('messages')], [['r2', 'r5', 'u20'], n])
})

test('a quiet look costs one list and one search; a read in Google Chat itself is seen', limit, async () => {
  const g = google()
  for (let i = 0; i < 30; i++) g.space({ id: `S${i}`, type: 'DIRECT_MESSAGE', read: i ? 0 : 50, messages: [{ from: DANA, ago: 20 + i, text: 'x' }] })
  const w = await from(g)
  w.asked.length = 0
  await w.pass(2 * MINUTE + 1_000)
  // The unread one's read time as well.
  assert.deepEqual(w.names(), ['spaces', 'mentions', 'spaceRead'])
  g.read('S0', 0)
  await w.pass(2 * MINUTE + 1_000)
  assert.equal(item(w, 'S0').read, true)
  // Marked unread there: now and then each space is looked at.
  g.read('S5', 60)
  await w.pass(25 * MINUTE)
  assert.equal(item(w, 'S5').read, false)
})

test('Mark read and unread of whole conversations and of threads reach Google, and nothing newer is hidden', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: DANA, ago: 5, text: 'hi' }] })
  g.space({ id: 'OPS', title: 'Backend', read: 60, seen: { a: 60 }, messages: [
    { id: 'a', from: MAREK, ago: 50, text: 'first' },
    { id: 'b', from: MAREK, ago: 40, text: 'second' },
    { id: 'r', from: LENA, ago: 10, text: 'answer', thread: 'a' },
  ] })
  const w = await from(g)
  assert.deepEqual(await mark(w, true, 'DM', 'OPS/threads/b', 'OPS/threads/a'), { done: ['spaces/OPS/threads/b', 'spaces/OPS/threads/a', 'spaces/DM'], refused: [] })
  assert.deepEqual([g.unread('DM'), g.unread('OPS')], [[], []])
  assert.deepEqual(ids(w).map((i) => item(w, i).read), [true, true, true])
  await mark(w, false, 'DM', 'OPS/threads/a')
  assert.deepEqual([g.unread('DM').length, g.unread('OPS')], [1, ['a.r']])
  await w.pass(3 * MINUTE)
  assert.deepEqual([item(w, 'DM').read, item(w, 'OPS/threads/a').read, item(w, 'OPS/threads/b').read], [false, false, true])

  // One that comes while the mark is on its way stays unread: it goes to what was in the list.
  const hold = gate()
  w.before = async ({ name }) => (name === 'setSpaceRead' ? hold.then(() => undefined) : undefined)
  const marking = mark(w, true, 'DM')
  g.say('DM', { from: DANA, ago: 0, text: 'and one more' })
  hold.open()
  await marking
  assert.equal(g.unread('DM').length, 1)
  await w.pass(3 * MINUTE)
  assert.deepEqual([item(w, 'DM').read, item(w, 'DM').preview], [false, 'and one more'])
})

test('a mark that would change other conversations is kept here, survives a restart, and ends with the next message', limit, async () => {
  const g = google()
  g.space({ id: 'OPS', title: 'Backend', read: 60, messages: [{ id: 'early', from: MAREK, ago: 50, text: 'early' }, { id: 'late', from: LENA, ago: 40, text: 'late' }] })
  let w = await from(g)
  assert.deepEqual((await mark(w, true, 'OPS/threads/late')).refused, [])
  assert.deepEqual([w.count('setSpaceRead'), g.unread('OPS').length], [0, 2])
  assert.deepEqual([item(w, 'OPS/threads/late').read, item(w, 'OPS/threads/early').read], [true, false])
  assert.equal(w.source.item('spaces/OPS/threads/late').kept, 'read')
  await w.pass(30 * MINUTE)
  assert.equal(item(w, 'OPS/threads/late').read, true)
  w = await w.again()
  await w.begin()
  await w.pass(3 * MINUTE)
  assert.equal(item(w, 'OPS/threads/late').read, true, 'after a restart')
  // Once the one before is read, Google is told of both.
  await mark(w, true, 'OPS/threads/early')
  assert.deepEqual(g.unread('OPS'), [])
  await w.pass(3 * MINUTE)
  assert.equal(w.source.item('spaces/OPS/threads/late').kept, null)

  g.space({ id: 'NEW', title: 'Shop', read: 60, messages: [{ id: 'e', from: MAREK, ago: 0, text: 'early' }, { id: 'l', from: LENA, ago: 0, text: 'late' }] })
  await w.pass(3 * MINUTE)
  await mark(w, true, 'NEW/threads/l')
  assert.equal(item(w, 'NEW/threads/l').read, true)
  g.say('NEW', { from: MAREK, ago: 0, text: '<users/1> still there?', thread: 'l', mentions: ['me'] })
  await w.pass(3 * MINUTE)
  assert.equal(item(w, 'NEW/threads/l').read, false, 'something newer is never hidden')
})

test('a mark that Google does not take: refused with the reason, and the list is as it was', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: DANA, ago: 5, text: 'hi' }] })
  const w = await from(g)
  g.noApp = true
  const { refused } = await mark(w, true, 'DM')
  assert.deepEqual([refused[0].reason, item(w, 'DM').read, w.r.status().problem.why, w.reader.state.state], ['refused', false, 'noApp', 'ok'])
  assert.match(refused[0].text, /Chat app configuration/)
  await w.pass(3 * MINUTE)
  assert.equal(w.r.status().problem.why, 'noApp', 'it is still so')
  g.noApp = false
  assert.deepEqual((await mark(w, true, 'DM')).refused, [])
  assert.equal(w.r.status().problem, null)
  assert.equal((await mark(w, true, 'NOBODY')).refused[0].reason, 'notFound')
  for (const [args, code] of [[{}, 'badParams'], [{ ids: ['x'] }, 'badParams'], [{ ids: [], read: true }, 'badParams'], [{ ids: Array(101).fill('x'), read: true }, 'badParams']]) await assert.rejects(w.source.setRead(args), { code })
})

test('whatever is marked: other conversations stay as they are at Google, and nothing newer than what was seen is read', { timeout: 60_000 }, async () => {
  let seed = 20_261_229
  const next = (n) => Math.floor((seed = (seed * 16_807) % 2_147_483_647) / 7) % n
  for (let round = 0; round < 400; round++) {
    const g = google()
    const messages = []
    const seen = {}
    const threads = 2 + next(4)
    let ago = 200
    for (let i = 0; i < 4 + next(12); i++) {
      const t = `t${next(threads)}`
      const there = messages.some((m) => m.id === t)
      const who = ['me', DANA, MAREK][next(3)]
      messages.push({ ...(there ? { id: `m${i}`, thread: t } : { id: t }), from: who, ago: (ago -= 1 + next(9)), text: `${i}`, ...(who !== 'me' && next(5) === 0 ? { mentions: ['me'] } : {}) })
      if (there && next(3) === 0) seen[t] = next(200)
    }
    g.space({ id: 'S', title: 'S', read: next(220), seen, messages })
    const w = await from(g)
    for (let step = 0; step < 6; step++) {
      const all = ids(w)
      if (!all.length) break
      const id = all[next(all.length)]
      const thread = id.split('/').at(-1)
      const read = next(3) > 0
      const at = `round ${round}, step ${step}: ${id} ${read}`
      const mine = (part) => part.startsWith(`${thread}.`)
      const was = { google: g.unread('S'), list: new Map(all.map((i) => [i, item(w, i).read])) }
      // Sometimes one comes that the list has not heard of.
      const late = next(4) === 0 ? g.say('S', { from: DANA, ago: 0, text: 'late', thread, mentions: ['me'] }) : null
      assert.deepEqual((await mark(w, read, id)).refused, [], at)
      const now = g.unread('S')
      // The person sees what they asked for, or, when they have not seen the newest message, that it is unread.
      if (!late) assert.equal(item(w, id).read, read, at)
      for (const i of all) if (i !== id && !late) assert.equal(item(w, i).read, was.list.get(i), `${at}, ${i} in the list`)
      if (read) {
        // Read at Google is only what was marked here now or before.
        const gone = was.google.filter((p) => !now.includes(p))
        for (const p of gone) assert.ok(mine(p) || was.list.get(`S/threads/${p.split('.')[0]}`) === true, `${at}: ${p} is read at Google`)
        if (late) assert.ok(now.includes(late), `${at}: the late one is unread`)
      } else {
        for (const p of now.filter((p) => !was.google.includes(p) && p !== late)) assert.ok(mine(p) || was.list.get(`S/threads/${p.split('.')[0]}`) === false, `${at}: ${p} is unread at Google`)
      }
      await w.pass(3 * MINUTE)
      if (late) assert.equal(item(w, id).read, false, `${at}: a newer one is shown`)
      else assert.equal(item(w, id).read, read, `${at}, after a look`)
    }
    await w.source.stop()
  }
})

test('Google asks to wait: nothing is asked until then, and it goes on by itself', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', messages: [{ from: DANA, ago: 5, text: 'hi' }] })
  const w = await from(g)
  w.before = async () => no(429, 'RATE_LIMIT_EXCEEDED', 'x', { 'retry-after': '600' })
  await w.pass(3 * MINUTE)
  assert.deepEqual([w.reader.state.state, w.reader.state.why, ids(w)], ['error', 'wait', ['DM']])
  const n = w.asked.length
  const { refused } = await mark(w, true, 'DM')
  assert.deepEqual([refused[0].reason, w.asked.length], ['busy', n])
  await w.pass(8 * MINUTE)
  assert.equal(w.asked.length, n)
  w.before = async () => {}
  await w.pass(4 * MINUTE)
  assert.deepEqual([w.reader.state.state, w.source.problem], ['ok', null])
  assert.ok(w.asked.length > n)
  // Without a time from Google the waits grow.
  w.before = async () => no(503, '')
  w.asked.length = 0
  await w.pass(60 * MINUTE)
  assert.ok(w.asked.length <= 8, String(w.asked.length))
})

test('many spaces keep to Google’s limits, also with others that use the same app', limit, async () => {
  const g = google()
  for (let i = 0; i < 900; i++) g.space({ id: `S${i}`, type: 'DIRECT_MESSAGE', messages: [{ from: DANA, ago: 5 + i, text: 'x' }] })
  const w = await from(g)
  await w.pass(12 * MINUTE)
  assert.equal(w.reader.items.size, 900)
  for (const a of w.asked) {
    const minute = w.asked.filter((b) => b.at >= a.at && b.at < a.at + MINUTE)
    assert.ok(minute.length <= 850, `${minute.length} in a minute`)
  }
})

test('one space that Google does not give costs itself; an answer that is none does not empty the list', limit, async () => {
  const g = google()
  for (const id of ['A', 'B', 'C']) g.space({ id, type: 'DIRECT_MESSAGE', messages: [{ from: DANA, ago: 5, text: id }] })
  const w = world({ google: g })
  w.before = async ({ id }) => (id === 'spaces/B' ? no(500, '') : undefined)
  await w.begin()
  assert.deepEqual([ids(w), w.reader.state.state], [['A', 'C'], 'ok'])
  w.before = async ({ name }) => (name === 'spaces' ? json(200, { spaces: 'x' }) : undefined)
  await w.pass(3 * MINUTE)
  assert.deepEqual([ids(w), w.reader.state.state], [['A', 'C'], 'error'])
  w.before = async () => {}
  await w.pass(12 * MINUTE)
  assert.deepEqual([ids(w), w.reader.state.state], [['A', 'B', 'C'], 'ok'])
  // One the person left is gone.
  g.leave('B')
  await w.pass(3 * MINUTE)
  assert.deepEqual(ids(w), ['A', 'C'])
})

test('content: the messages in order, only for the rev there is, and not when it is switched off', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', messages: [
    { id: 'a', from: DANA, ago: 9, text: 'is it *done*?' },
    { id: 'b', from: 'me', ago: 8, text: 'yes' },
    { id: 'c', from: DANA, ago: 7, text: 'see <https://harbor.example/x|this>', more: { attachment: [{ contentName: 'plan.pdf', contentType: 'application/pdf' }] } },
  ] })
  const w = await from(g)
  const { id, rev } = item(w, 'DM')
  const ask = (args) => w.settle().then(() => w.source.content(args))
  const { parts, ...rest } = await ask({ id, rev })
  assert.deepEqual(rest, { rev })
  assert.deepEqual(parts.map(({ from, mine, text }) => [from, mine ?? false, text]), [
    ['Dana Wells', false, 'is it done?'],
    ['Sam Rivers', true, 'yes'],
    ['Dana Wells', false, 'see this <https://harbor.example/x>\n[file: plan.pdf]'],
  ])
  assert.equal(await ask({ id, rev: 'older' }), null)
  assert.equal(await ask({ id: 'spaces/X', rev }), null)
  // A newer one came that the list does not have yet.
  g.say('DM', { from: DANA, ago: 0, text: 'and?' })
  assert.equal(await ask({ id, rev }), null)
  assert.ok(w.source.describe().can.includes('content'))
  w.set({ fullText: false })
  assert.equal(w.source.describe().can.includes('content'), false)
  await w.pass(3 * MINUTE)
  assert.equal(await ask({ id, rev: item(w, 'DM').rev }), null)
  w.set({ fullText: true })
  for (let i = 0; i < 25; i++) await ask({ id, rev: item(w, 'DM').rev }).catch((e) => assert.equal(e.code, 'limited'))
  await assert.rejects(ask({ id, rev: item(w, 'DM').rev }), { code: 'limited' })
  await assert.rejects(ask({}), { code: 'badParams' })
})

test('another account: nothing of the first one is left, here or in the storage', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', messages: [{ from: DANA, ago: 5, text: 'a secret plan' }] })
  const w = await from(g)
  await w.pass(MINUTE)
  assert.ok([...w.store.data.values()].some((v) => v.includes('a secret plan')))
  await w.r.account.signOut()
  await w.pass(MINUTE)
  assert.deepEqual([ids(w), w.reader.state.state], [[], 'signedOut'])
  assert.ok(![...w.store.data.values()].some((v) => /secret plan|Dana/.test(v)))
  assert.deepEqual(w.warned, [])
})

test('two marks of one conversation that both fail: it is what Google says, not what the first one said', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: DANA, ago: 5, text: 'hi' }] })
  const w = await from(g)
  const hold = gate()
  w.before = async ({ name }) => (name === 'setSpaceRead' ? hold.then(() => no(500, '')) : undefined)
  const both = [mark(w, true, 'DM'), mark(w, false, 'DM')]
  await w.settle()
  hold.open()
  const [a] = await Promise.all(both)
  await w.settle()
  assert.deepEqual([a.refused.length, item(w, 'DM').read, g.unread('DM').length], [1, false, 1])
  // And the other way round, of one that is read.
  g.read('DM', 0)
  await w.pass(3 * MINUTE)
  assert.equal(item(w, 'DM').read, true)
  const two = [mark(w, false, 'DM'), mark(w, true, 'DM')]
  await Promise.all(two)
  await w.settle()
  assert.equal(item(w, 'DM').read, true)
})

test('the list of spaces knows of a message before the messages do: it is asked for again, though nothing else moves', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 0, messages: [{ from: DANA, ago: 5, text: 'old' }] })
  const w = await from(g)
  g.say('DM', { from: DANA, ago: 0, text: 'new' })
  let late = true
  w.after = async ({ name, answer }) => {
    if (name !== 'messages' || !late) return undefined
    const { messages } = await answer.json()
    return json(200, { messages: messages.filter((m) => m.text !== 'new') })
  }
  await w.pass(2 * MINUTE + 1_000)
  assert.equal(item(w, 'DM').preview, 'old')
  late = false
  await w.pass(2 * MINUTE + 1_000)
  assert.deepEqual([item(w, 'DM').preview, item(w, 'DM').read], ['new', false])
  // One that never comes, as after a deletion, is not asked for for ever.
  late = true
  g.say('DM', { from: DANA, ago: 0, text: 'new' })
  await w.pass(12 * MINUTE)
  const n = w.count('messages')
  g.read('DM', 0)
  await w.pass(6 * MINUTE)
  assert.ok(w.count('messages') - n <= 1, String(w.count('messages') - n))
})

test('what was deleted or edited leaves the list: soon while it is unread, and in hours when it is read, over a restart too', limit, async () => {
  const g = google()
  for (const [id, read] of [['UN', 60], ['RE', 0]]) g.space({ id, type: 'DIRECT_MESSAGE', read, messages: [{ id: 'a', from: DANA, ago: 9, text: 'first' }, { id: 'b', from: DANA, ago: 5, text: 'the password' }] })
  g.space({ id: 'OPS', title: 'Backend', read: 0, messages: [{ id: 't', from: MAREK, ago: 5, text: 'a thread' }, { id: 'u', from: MAREK, ago: 4, text: 'another' }] })
  let w = await from(g)
  g.edit('UN', 'b.b', null)
  g.edit('RE', 'b.b', null)
  g.edit('OPS', 't.t', null)
  await w.pass(30 * MINUTE)
  assert.deepEqual([item(w, 'UN').preview, item(w, 'RE').preview], ['first', 'the password'])
  w = await w.again()
  await w.begin()
  await w.pass(6 * 60 * MINUTE)
  assert.deepEqual([item(w, 'RE').preview, ids(w)], ['first', ['OPS/threads/u', 'RE', 'UN']])
  await w.pass(MINUTE)
  assert.ok(![...w.store.data.values()].some((v) => v.includes('the password')))
})

test('calls that nobody answers end the look in a minute or two, however many threads and spaces wait', limit, async () => {
  const slow = async (w, which) => {
    w.before = async (call) => {
      if (!which(call)) return undefined
      await new Promise((go) => w.clock.after(20_000, go))
      throw new TypeError('no answer')
    }
    w.asked.length = 0
    const start = w.clock.run
    while (w.reader.state.state === 'ok' && w.clock.run - start < 60 * MINUTE) await w.pass(5_000)
    return (w.clock.run - start) / 1000
  }
  const g = google()
  for (let s = 0; s < 40; s++) {
    const messages = []
    for (let i = 0; i < 30; i++) messages.push({ id: `t${i}`, from: MAREK, ago: 100 - i, text: `${i}` }, { from: 'users/9', named: false, ago: 40 - i, text: 'answer', thread: `t${i}` })
    g.space({ id: `S${s}`, title: `S${s}`, read: 60, messages })
  }
  for (const [name, which] of [['threads', (c) => c.name === 'threadRead'], ['all', () => true], ['every other space', (c) => c.name === 'messages' && Number(c.id.slice(8)) % 2 === 0]]) {
    const w = world({ google: g })
    void w.begin()
    await w.settle()
    const took = await slow(w, which)
    assert.ok(took <= 200, `${name}: ${took} s`)
    assert.equal(w.reader.state.why, 'network', name)
    await w.source.stop()
  }
  // Names alone cost one wait for each that reads, and then none.
  const w = world({ google: g })
  w.before = async ({ name }) => {
    if (name !== 'people') return undefined
    await new Promise((go) => w.clock.after(20_000, go))
    throw new TypeError('no answer')
  }
  void w.begin()
  await w.pass(3 * MINUTE)
  assert.ok(w.count('people') <= 4, String(w.count('people')))
  assert.equal(w.reader.state.state, 'ok')
})

test('a limit of Google’s is said as that, whichever call hears of it', limit, async () => {
  for (const which of ['spaces', 'mentions', 'spaceRead', 'messages', 'threadRead', 'people', 'me', 'own']) {
    const g = google()
    g.space({ id: 'OPS', title: 'Backend', read: 60, messages: [{ id: 'a', from: 'users/9', named: false, ago: 5, text: 'x' }, { from: MAREK, ago: 4, text: 'y', thread: 'a' }] })
    const w = world({ google: g, kept: { clientId: ID, grant: 'G-1', email: 'sam@harbor.example', owner: 'O-0', ...(['me', 'own'].includes(which) ? {} : { user: 'users/1' }) } })
    w.before = async ({ name }) => (name === which ? no(429, 'RATE_LIMIT_EXCEEDED', 'x', { 'retry-after': '600' }) : undefined)
    await w.begin()
    assert.deepEqual([w.reader.state.state, w.reader.state.why, w.r.status().state], ['error', 'wait', 'signedIn'], which)
    const n = w.asked.length
    await w.pass(9 * MINUTE)
    assert.equal(w.asked.length, n, which)
  }
})

test('a secret store that is locked at the start or later: once it is open the list goes on by itself', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', messages: [{ from: DANA, ago: 5, text: 'hi' }] })
  const w = world({ google: g })
  w.r.locked = true
  await w.begin()
  assert.deepEqual([w.reader.state.state, w.reader.state.why, ids(w)], ['error', 'locked', []])
  w.r.wake()
  await w.settle()
  assert.equal(w.reader.state.why, 'locked')
  w.r.locked = false
  w.r.wake()
  await w.settle()
  assert.deepEqual([w.reader.state.state, ids(w)], ['ok', ['DM']])

  const { refresh } = w.r
  w.r.refresh = async () => {
    throw Object.assign(new Error('x'), { reason: 'locked' })
  }
  await w.pass(65 * MINUTE)
  assert.deepEqual([w.reader.state.state, w.reader.state.why, ids(w)], ['error', 'locked', ['DM']])
  w.r.refresh = refresh
  await w.pass(11 * MINUTE)
  assert.equal(w.reader.state.state, 'ok')
})

test('one text at a time: another call meanwhile is told when to come again, and one that is switched off is not given', limit, async () => {
  const g = google()
  for (const id of ['A', 'B']) g.space({ id, type: 'DIRECT_MESSAGE', messages: [{ from: DANA, ago: 5, text: id }] })
  const w = await from(g)
  const ask = (i) => w.source.content({ id: `spaces/${i}`, rev: item(w, i).rev })
  let hold = gate()
  w.before = async ({ name }) => (name === 'messages' ? hold.then(() => undefined) : undefined)
  const n = w.count('messages')
  const one = ask('A')
  await w.settle()
  await assert.rejects(ask('B'), { code: 'limited', retryMs: 2_000 })
  hold.open()
  assert.equal((await one).parts[0].text, 'A')
  assert.equal((await ask('B')).parts[0].text, 'B')
  assert.equal(w.count('messages') - n, 2)
  hold = gate()
  const off = ask('A')
  await w.settle()
  w.set({ fullText: false })
  hold.open()
  assert.equal(await off, null)
})

test('a hundred marks, and a first look at many spaces, make the list a few times and not once for each', limit, async () => {
  const g = google()
  for (let i = 0; i < 200; i++) g.space({ id: `S${i}`, type: 'DIRECT_MESSAGE', read: 1_000, messages: [{ from: DANA, ago: 5 + i, text: 'x' }] })
  const w = world({ google: g })
  let made = 0
  const { shown } = w.chats
  w.chats.shown = () => (made++, shown.call(w.chats))
  await w.begin()
  assert.deepEqual([w.reader.items.size, made <= 5], [200, true], String(made))
  made = 0
  const { done } = await mark(w, true, ...Array.from({ length: 100 }, (_, i) => `S${i}`))
  assert.equal(done.length, 100)
  assert.ok(made <= 3, String(made))
  assert.equal([...w.reader.items.values()].filter((i) => i.read).length, 100)
})

test('Mark unread never goes back over a mention in another thread that was read, nor over messages nobody knows of', limit, async () => {
  // Two mentions in a thread nobody follows: the older one is read, the newer one is not.
  const g = google()
  g.space({ id: 'OPS', title: 'Backend', read: 20, messages: [
    { id: 't', from: MAREK, ago: 90, text: 'first' },
    { id: 'old', from: MAREK, ago: 40, text: '<users/1>', thread: 't', mentions: ['me'] },
    { id: 'new', from: MAREK, ago: 10, text: '<users/1>', thread: 't', mentions: ['me'] },
    { id: 'u', from: LENA, ago: 50, text: 'other' },
  ] })
  const w = await from(g)
  assert.deepEqual(g.unread('OPS'), ['t.new'])
  assert.deepEqual((await mark(w, false, 'OPS/threads/u')).refused, [])
  assert.deepEqual([g.unread('OPS'), item(w, 'OPS/threads/u').read, w.source.item('spaces/OPS/threads/u').kept], [['t.new'], false, 'unread'])

  // Not all is known since the message.
  const space = { id: 'spaces/S', read: '2026-12-28T11:00:00.000000Z', from: '2026-12-28T10:00:00.000000Z' }
  const conv = { id: 'spaces/S/threads/a', last: { at: '2026-12-28T09:00:00.000000Z', reply: false }, top: '2026-12-28T09:00:00.000000Z', reply: '', asks: '', r: null }
  assert.deepEqual(planOf({ ...space, convs: new Map([[conv.id, conv]]) }, conv, false), {})
  assert.deepEqual(planOf({ ...space, from: '', convs: new Map([[conv.id, conv]]) }, conv, false), { space: '2026-12-28T08:59:59.999999Z' })
})

test('one busy thread hides no other: a space is read back to the first day, in pages, and later only what is new', limit, async () => {
  const g = google()
  const messages = [{ id: 'quiet', from: DANA, ago: 5_000, text: 'nobody answered' }, { id: 'busy', from: MAREK, ago: 4_000, text: 'go' }]
  for (let i = 0; i < 900; i++) messages.push({ from: LENA, ago: 3_900 - i, text: `${i}`, thread: 'busy' })
  // Older than the first day: it is not looked for.
  for (let i = 0; i < 500; i++) messages.push({ from: LENA, ago: 50_000 + i, text: 'x', thread: 'ages' })
  g.space({ id: 'OPS', title: 'Backend', read: 6_000, messages })
  const w = await from(g)
  assert.deepEqual([ids(w), w.reader.state.text], [['OPS/threads/busy', 'OPS/threads/quiet'], ''])
  assert.ok(w.asked.filter((a) => a.name === 'messages' && a.id === 'spaces/OPS').length <= 6)
  w.asked.length = 0
  g.say('OPS', { from: DANA, ago: 0, text: 'news' })
  await w.pass(2 * MINUTE + 1_000)
  assert.equal(w.asked.filter((a) => a.name === 'messages' && a.id === 'spaces/OPS').length, 1)
  // What was known counts on: the quiet one is marked at Google too.
  await mark(w, true, 'OPS/threads/quiet')
  assert.equal(g.unread('OPS').includes('quiet.quiet'), false)
})

test('too much to read: at most ten pages of a space and two hundred more a look, and the list says what is left out', limit, async () => {
  const all = google()
  Object.assign(all, { pageSize: 30 })
  for (let s = 0; s < 40; s++) all.space({ id: `S${s}`, title: `S${s}`, threaded: false, messages: Array.from({ length: 200 }, (_, i) => ({ from: DANA, ago: 5 + s + i, text: 'x' })) })
  const w = await from(all)
  // Seven pages each: the first ones to the end, and the others at the next look.
  assert.equal(w.count('messages'), 40 + 200)
  assert.equal(w.reader.state.text, 'Of some busy spaces only the newest messages are looked at.')
  assert.equal(w.reader.items.size, 40)
  await w.pass(5 * MINUTE)
  assert.equal(w.reader.state.text, '')
  const n = w.count('messages')
  await w.pass(2 * MINUTE)
  assert.ok(w.count('messages') - n <= 40)

  // More than ten pages: that is where it ends, and it is said.
  all.space({ id: 'BIG', title: 'Big', threaded: false, messages: Array.from({ length: 400 }, (_, i) => ({ from: DANA, ago: i / 10, text: 'x' })) })
  const before = w.count('messages')
  await w.pass(2 * MINUTE + 1_000)
  assert.equal(w.asked.slice().filter((a) => a.id === 'spaces/BIG' && a.name === 'messages').length, 10)
  assert.ok(w.count('messages') > before)
  assert.match(w.reader.state.text, /only the newest messages/)
  for (const a of w.asked) assert.ok(w.asked.filter((b) => b.at >= a.at && b.at < a.at + MINUTE).length <= 850)
})

test('a slow mark holds up its own space alone, and marks that nobody answers end in a minute, however many', limit, async () => {
  const g = google()
  for (let i = 0; i < 100; i++) g.space({ id: `S${i}`, type: 'DIRECT_MESSAGE', read: 1_000, messages: [{ from: DANA, ago: 5 + i, text: 'x' }] })
  const w = await from(g)
  const hold = gate()
  w.before = async ({ name, id }) => (name === 'setSpaceRead' && id === 'spaces/S0' ? hold.then(() => undefined) : undefined)
  const slow = mark(w, true, 'S0')
  await w.settle()
  assert.deepEqual((await mark(w, true, 'S1')).done, ['spaces/S1'])
  assert.deepEqual([g.unread('S0').length, g.unread('S1').length], [1, 0])
  hold.open()
  assert.deepEqual((await slow).done, ['spaces/S0'])

  // Nobody answers the first four: the others of their own spaces are given up, and no other space's, though they waited too.
  g.space({ id: 'OPS', title: 'Backend', read: 1_000, seen: { a: 900, b: 900, c: 900 }, messages: ['a', 'b', 'c'].flatMap((id) => [{ id, from: 'me', ago: 50, text: id }, { from: MAREK, ago: 9, text: 'answer', thread: id }]) })
  await w.pass(3 * MINUTE)
  w.before = async ({ name, id }) => {
    if (name !== 'setThreadRead' && !['spaces/S8', 'spaces/S9', 'spaces/S10', 'spaces/S11'].includes(id)) return undefined
    await new Promise((go) => w.clock.after(20_000, go))
    throw new TypeError('no answer')
  }
  w.asked.length = 0
  const some = mark(w, true, 'OPS/threads/a', 'OPS/threads/b', 'OPS/threads/c', ...Array.from({ length: 10 }, (_, i) => `S${i + 2}`))
  await w.pass(MINUTE)
  const { done: well, refused: ill } = await some
  assert.deepEqual([well.length, ill.map((r) => r.id.slice(7)).sort()], [6, ['OPS/threads/a', 'OPS/threads/b', 'OPS/threads/c', 'S10', 'S11', 'S8', 'S9']])
  assert.equal(w.count('setThreadRead'), 1)

  let [now, most] = [0, 0]
  w.before = async ({ name }) => {
    if (name !== 'setSpaceRead') return undefined
    most = Math.max(most, ++now)
    await new Promise((go) => w.clock.after(20_000, go))
    now--
    throw new TypeError('no answer')
  }
  let end = null
  const start = w.clock.run
  const marking = w.source.setRead({ ids: Array.from({ length: 88 }, (_, i) => `spaces/S${i + 12}`), read: true }).then((r) => ((end = w.clock.run), r))
  await w.pass(5 * MINUTE)
  const { done, refused } = await marking
  assert.deepEqual([done.length, refused.length, new Set(refused.map((r) => r.reason))], [0, 88, new Set(['offline'])])
  assert.ok(end - start < MINUTE && most <= 4, `${end - start} ms, ${most} at once`)
  // None goes out later, when nobody waits for it.
  assert.ok(w.asked.filter((a) => a.name === 'setSpaceRead' && a.at > end).length === 0)
  assert.equal(item(w, 'S50').read, false)
})

test('more than a thousand: the newest stay, read or not', limit, async () => {
  const g = google()
  for (let i = 0; i < 1_100; i++) g.space({ id: `S${i}`, type: 'DIRECT_MESSAGE', read: i < 200 ? 0 : 20_000, messages: [{ from: DANA, ago: 5 + i, text: 'x' }] })
  const w = await from(g)
  await w.pass(12 * MINUTE)
  assert.equal(w.reader.items.size, 1_000)
  assert.deepEqual([item(w, 'S0')?.read, item(w, 'S999')?.read, item(w, 'S1000')], [true, false, undefined])
  assert.equal(w.reader.state.text, 'Only the newest 1,000 are here.')
})

test('thread read times that nobody answers keep no other space away: what was not tried comes first at the next look', limit, async () => {
  const g = google()
  for (let s = 0; s < 8; s++) g.space({ id: `T${s}`, title: `T${s}`, read: 60, messages: [{ id: 'a', from: MAREK, ago: 9 + s, text: 'x' }, { from: LENA, ago: 5 + s, text: 'y', thread: 'a' }] })
  for (let s = 0; s < 20; s++) g.space({ id: `D${s}`, type: 'DIRECT_MESSAGE', read: 600, messages: [{ from: DANA, ago: 300 + s, text: 'x' }] })
  const w = world({ google: g })
  w.before = async ({ name }) => {
    if (name !== 'threadRead') return undefined
    await new Promise((go) => w.clock.after(20_000, go))
    throw new TypeError('no answer')
  }
  void w.begin()
  await w.pass(5 * MINUTE)
  assert.equal(ids(w).filter((i) => i.startsWith('D')).length, 20)
  w.before = async () => {}
  await w.pass(25 * MINUTE)
  assert.equal(w.reader.items.size, 28)
})

test('a deleted first message takes its words with it, and so does an edited one: from the list, over a restart, however old it is', limit, async () => {
  const g = google()
  const old = 45 * 24 * 60
  g.space({ id: 'OPS', title: 'Backend', read: 0, messages: [
    { id: 'new', from: MAREK, ago: 50, text: 'secret one' }, { from: LENA, ago: 40, text: 'a', thread: 'new' },
    { id: 'mine', from: 'me', ago: 50, text: 'secret two' }, { from: LENA, ago: 40, text: 'b', thread: 'mine' },
    { id: 'old', from: MAREK, ago: old, text: 'secret three' }, { from: LENA, ago: 40, text: 'c', thread: 'old' },
    { id: 'edit', from: MAREK, ago: old, text: 'secret four' }, { from: LENA, ago: 40, text: 'd', thread: 'edit' },
  ] })
  let w = await from(g)
  const titles = () => ['new', 'mine', 'old', 'edit'].map((t) => item(w, `OPS/threads/${t}`).title)
  assert.deepEqual(titles(), ['Backend: secret one', 'Backend: secret two', 'Backend: secret three', 'Backend: secret four'])
  for (const t of ['new', 'mine', 'old']) g.edit('OPS', `${t}.${t}`, null)
  g.edit('OPS', 'edit.edit', { text: 'plain', formattedText: 'plain' })
  w = await w.again()
  await w.begin()
  await w.pass(6 * 60 * MINUTE + 5 * MINUTE)
  assert.deepEqual(titles(), ['Backend', 'Backend', 'Backend', 'Backend: plain'])
  await w.pass(MINUTE)
  assert.ok(![...w.store.data.values()].some((v) => v.includes('secret')))
})

test('a kept mark whose part of the storage cannot be read at the start is there once it can be', limit, async () => {
  const g = google()
  g.space({ id: 'OPS', title: 'Backend', read: 60, messages: [{ id: 'early', from: MAREK, ago: 50, text: 'early' }, { id: 'late', from: LENA, ago: 40, text: 'late' }] })
  let w = await from(g)
  await mark(w, true, 'OPS/threads/late')
  for (const what of ['part/', 'list']) {
    w = await w.again()
    w.store.fail = (op, key) => {
      if (op === 'get' && key.startsWith(what)) throw new Error('busy')
    }
    await w.begin()
    await w.pass(5 * MINUTE)
    assert.equal(item(w, 'OPS/threads/late').read, false, `${what}: Google says so`)
    w.store.fail = () => {}
    await w.pass(5 * MINUTE)
    assert.deepEqual([item(w, 'OPS/threads/late').read, item(w, 'OPS/threads/early').read], [true, false], what)
  }
})

test('more than 150 threads of a space: the newest are listed, and the list says that something is left out', limit, async () => {
  const g = google()
  g.space({ id: 'OPS', title: 'Backend', messages: Array.from({ length: 160 }, (_, i) => ({ id: `t${i}`, from: MAREK, ago: 500 - i, text: `${i}` })) })
  const w = await from(g)
  const says = 'Of some busy spaces only the newest messages are looked at.'
  assert.deepEqual([w.reader.items.size, w.reader.state.text], [150, says])
  g.say('OPS', { from: MAREK, ago: 0, text: 'one more' })
  await w.pass(5 * MINUTE)
  assert.deepEqual([w.reader.items.size, w.reader.state.text], [150, says])
})

/** What a press on refresh comes to, or `waits` while it is not answered. */
const pressed = (w) => {
  const r = { said: 'waits' }
  void w.source.refresh().then((v) => (r.said = v.looked))
  return r
}

test('the person asks for a look: it is made now, many presses are one, and it is answered once it is over', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: DANA, ago: 5, text: 'first' }] })
  const w = await from(g)
  await w.pass(5_000)
  assert.ok(w.source.describe().can.includes('refresh'))
  g.space({ id: 'DM2', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: LENA, ago: 0, text: 'news' }] })
  const held = gate()
  w.before = async () => void (await held)
  const asked = w.asked.length
  const all = [pressed(w), pressed(w), pressed(w)]
  await w.settle()
  assert.deepEqual([all.map((p) => p.said), w.asked.length - asked], [['waits', 'waits', 'waits'], 1])
  held.open()
  w.before = async () => {}
  await w.settle()
  assert.deepEqual([all.map((p) => p.said), ids(w)], [[true, true, true], ['DM', 'DM2']])
})

test('a look asked for while Google is out of reach is tried at once and says no; while it asks to wait there is none', limit, async () => {
  const g = google()
  g.space({ id: 'DM', type: 'DIRECT_MESSAGE', read: 60, messages: [{ from: DANA, ago: 5, text: 'first' }] })
  const w = await from(g)
  w.before = async () => { throw new TypeError('x') }
  await w.pass(30 * MINUTE)
  let asked = w.asked.length
  const no1 = pressed(w)
  await w.settle()
  assert.deepEqual([no1.said, w.asked.length > asked, w.reader.state.state], [false, true, 'error'])
  w.before = async () => {}
  const yes = pressed(w)
  await w.settle()
  assert.deepEqual([yes.said, w.reader.state.state], [true, 'ok'])
  w.before = async () => no(429, 'RATE_LIMIT_EXCEEDED', 'x', { 'retry-after': '600' })
  await w.pass(3 * MINUTE)
  asked = w.asked.length
  const held = pressed(w)
  await w.settle()
  assert.deepEqual([held.said, w.asked.length - asked], [false, 0])
  // Stopped, nobody waits for it any more.
  w.before = async () => {}
  await w.pass(20 * MINUTE)
  w.before = () => new Promise(() => {})
  const last = pressed(w)
  await w.settle()
  assert.equal(last.said, 'waits')
  void w.source.stop()
  await w.settle()
  assert.equal(last.said, false)
})
