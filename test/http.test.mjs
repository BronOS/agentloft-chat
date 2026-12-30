// The one way out: every address the plugin can call, and that nothing else goes. No request leaves this machine: `fetch`
// is a fake for the whole file.
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { call, gate, ChatError, requestOf, retryOf, ROUTE_NAMES } from '../backend/http.js'

const API = 'https://chat.googleapis.com/v1/'
const PEOPLE = 'https://people.googleapis.com/v1/'
const TIME = '2026-12-28T12:00:00.000001Z'
const token = 'AT-SECRET'
let asked, answer
beforeEach(() => {
  asked = []
  answer = () => new Response('{}')
  globalThis.fetch = async (url, init) => (asked.push({ url, ...init }), answer(init))
})
const reasoned = (status, reason, more = {}) => new Response(JSON.stringify({ error: { errors: [{ reason }], message: 'project 12345 of sam' } }), { status, ...more })
const said = (more) => (status) => new Response(JSON.stringify({ error: { code: status, message: 'project 12345 of sam', ...more } }), { status })
const worded = (message) => said({ message: `${message} (project 12345 of sam)` })
const detailed = (reason) => said({ details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }] })
const why = async (work) => {
  const e = await work.then(() => assert.fail('it should have failed'), (e) => e)
  assert.ok(e instanceof ChatError, String(e))
  assert.doesNotMatch(`${e.message} ${e.stack} ${JSON.stringify(e)}`, /AT-SECRET|12345|sam/)
  return e
}

test('every address the plugin can call is one of these', { timeout: 2000 }, async () => {
  const search = { filter: 'annotations.user_mentions.user.name:"users/me" AND is_unread()', pageSize: 100, view: 'SEARCH_MESSAGES_VIEW_FULL' }
  const all = {
    spaces: [
      [{}, 'GET', `${API}spaces?pageSize=1000`],
      [{ one: true }, 'GET', `${API}spaces?pageSize=1`],
      [{ page: 'p&q#' }, 'GET', `${API}spaces?pageSize=1000&pageToken=p%26q%23`],
    ],
    spaceRead: [[{ space: 'spaces/A-1' }, 'GET', `${API}users/me/spaces/A-1/spaceReadState`]],
    threadRead: [[{ thread: 'spaces/A-1/threads/b.c' }, 'GET', `${API}users/me/spaces/A-1/threads/b.c/threadReadState`]],
    messages: [
      [{ space: 'spaces/A', size: 200 }, 'GET', `${API}spaces/A/messages?pageSize=200&orderBy=createTime+DESC&markupSyntax=MARKUP_SYNTAX_CHAT`],
      [{ thread: 'spaces/A/threads/b', size: 1, oldest: true, deleted: true }, 'GET', `${API}spaces/A/messages?pageSize=1&orderBy=createTime+ASC&filter=thread.name+%3D+spaces%2FA%2Fthreads%2Fb&showDeleted=true&markupSyntax=MARKUP_SYNTAX_CHAT`],
    ],
    mentions: [[{ filter: 'x' }, 'POST', `${API}spaces/-/messages:search`, search]],
    own: [[{}, 'POST', `${API}spaces/-/messages:search`, { filter: 'sender.name = "users/me"', pageSize: 1 }]],
    file: [[{ file: 'ClxzcGFj/a=_-~' }, 'GET', `${API}media/ClxzcGFj/a=_-~?alt=media`]],
    me: [[{}, 'GET', `${PEOPLE}people/me?personFields=names%2CemailAddresses`]],
    people: [[{ users: ['users/1', 'users/22'] }, 'GET', `${PEOPLE}people:batchGet?resourceNames=people%2F1&resourceNames=people%2F22&personFields=names`]],
    setSpaceRead: [[{ space: 'spaces/A', time: TIME }, 'PATCH', `${API}users/me/spaces/A/spaceReadState?updateMask=lastReadTime`, { lastReadTime: TIME }]],
    setThreadRead: [[{ thread: 'spaces/A/threads/b', time: TIME }, 'PATCH', `${API}users/me/spaces/A/threads/b/threadReadState?updateMask=lastReadTime`, { lastReadTime: TIME }]],
  }
  assert.deepEqual(ROUTE_NAMES, Object.keys(all), 'a new address belongs in this test')
  for (const name of ROUTE_NAMES) {
    for (const [args, method, path, body] of all[name]) {
      asked = []
      await call(name, args, { token })
      assert.equal(asked.length, 1)
      const [sent] = asked
      assert.deepEqual([sent.method, sent.url, sent.redirect], [method, path, 'manual'])
      assert.deepEqual(sent.body === undefined ? undefined : JSON.parse(sent.body), body)
      assert.equal(sent.headers.authorization, `Bearer ${token}`)
      assert.ok(!sent.url.includes(token))
    }
  }
})

test('nothing but a read time can be written, and nothing can lead elsewhere', { timeout: 2000 }, async () => {
  const read = JSON.stringify({ lastReadTime: TIME })
  const mask = '?updateMask=lastReadTime'
  const no = [
    ['GET', 'https://evil.example/v1/spaces'],
    ['GET', 'http://chat.googleapis.com/v1/spaces'],
    ['GET', 'https://chat.googleapis.com.evil.example/v1/spaces'],
    ['GET', 'https://a:b@chat.googleapis.com/v1/spaces'],
    ['GET', `${API}users/users%2F7/spaces/A/spaceReadState`],
    ['GET', `${API}users/7/spaces/A/spaceReadState`],
    ['GET', `${API}spaces/A`],
    ['GET', `${API}spaces/A/members`],
    ['GET', `${API}media/../spaces`],
    ['GET', `${API}media/%2e%2e/spaces`],
    ['GET', `${API}media/a//b`],
    ['GET', 'nonsense'],
    ['GET', `${API}spaces`, '{}'],
    ['GET', `${PEOPLE}people/7`],
    ['GET', `${PEOPLE}people:searchDirectoryPeople`],
    ['POST', `${API}spaces/A/messages`, JSON.stringify({ text: 'hello' })],
    ['POST', `${API}spaces`, '{}'],
    ['POST', `${API}media/a`, '{}'],
    ['POST', `${API}spaces/-/messages:search`, JSON.stringify({ filter: 'budget' })],
    ['POST', `${API}spaces/-/messages:search`],
    ['PATCH', `${API}spaces/A/messages/b${mask}`, read],
    ['PATCH', `${API}users/me/spaces/A/spaceReadState`, read],
    ['PATCH', `${API}users/me/spaces/A/spaceReadState?updateMask=*`, read],
    ['PATCH', `${API}users/me/spaces/A/spaceReadState${mask}`],
    ['PATCH', `${API}users/me/spaces/A/spaceReadState${mask}`, JSON.stringify({ lastReadTime: TIME, name: 'x' })],
    ['PATCH', `${API}users/me/spaces/A/spaceNotificationSetting${mask}`, read],
    ['PUT', `${API}users/me/spaces/A/spaceReadState${mask}`, read],
    ['DELETE', `${API}spaces/A/messages/b`],
    ['DELETE', `${API}spaces/A`],
  ]
  for (const [method, url, body] of no) assert.throws(() => gate({ method, url, body }), { kind: 'unsafe' }, `${method} ${url} ${body}`)
  const bad = ['', 'A', 'spaces/', 'spaces/-', 'spaces/../x', 'spaces/A/messages', 'spaces/a?b', 'spaces/a#b', 'spaces/%2e', 'spaces/é', `spaces/${'a'.repeat(65)}`, 7, null, undefined, ['spaces/A']]
  for (const space of bad) {
    if (space !== 'spaces/-') assert.throws(() => requestOf('messages', { space, size: 1 }), { kind: 'unsafe' }, String(space))
    assert.throws(() => requestOf('setSpaceRead', { space: space === 'spaces/-' ? '' : space, time: TIME }), { kind: 'unsafe' }, String(space))
  }
  for (const thread of ['spaces/A', 'spaces/A/threads/', 'spaces/A/threads/a b', 'spaces/A/threads/a" OR 1', 'spaces/A/threads/../../b', 'spaces/A/threads/a/b', null]) {
    for (const name of ['messages', 'threadRead', 'setThreadRead']) assert.throws(() => requestOf(name, { thread, space: thread, size: 1, time: TIME }), { kind: 'unsafe' }, `${name} ${thread}`)
  }
  for (const file of ['', '../x', 'a/../b', '/a', 'a//b', 'a?b', 'a#b', 'a%2e', 'é', 'a b', 'a'.repeat(2049), 7, null, undefined]) assert.throws(() => requestOf('file', { file }), { kind: 'unsafe' }, String(file))
  for (const time of ['', 'now', 0, null, undefined, '2026-13-45T99:00:00Z', `${TIME}"`]) assert.throws(() => requestOf('setSpaceRead', { space: 'spaces/A', time }), { kind: 'unsafe' }, String(time))
  for (const size of [0, 1001, 1.5, '5', undefined]) assert.throws(() => requestOf('messages', { space: 'spaces/A', size }), { kind: 'unsafe' }, String(size))
  for (const user of ['users/', 'people/1', 'users/1/2', 'users/a b', null]) assert.throws(() => requestOf('people', { users: ['users/1', user] }), { kind: 'unsafe' }, String(user))
  for (const name of ['send', 'create', 'constructor', '__proto__', '']) assert.equal((await why(call(name, {}, { token }))).kind, 'unsafe')
  assert.deepEqual(asked, [])
})

test('no other file of the plugin reaches the network or knows of its fetch', () => {
  const root = fileURLToPath(new URL('..', import.meta.url))
  const files = ['backend', 'views'].flatMap((d) =>
    readdirSync(join(root, d), { recursive: true, withFileTypes: true })
      .filter((e) => e.isFile())
      .map((e) => join(e.parentPath, e.name)),
  )
  assert.ok(files.length > 5)
  const out = /\bfetch\b|WebSocket|WebTransport|EventSource|XMLHttpRequest|sendBeacon|\bDeno\b|node:|\bimport\s*\(|<form|<iframe|<img/
  const name = (f) => f.slice(root.length)
  const code = (f) => readFileSync(f, 'utf8').replace(/^\s*(\/\/|\*|\/\*).*$/gm, '')
  assert.deepEqual(files.filter((f) => out.test(code(f))).map(name), ['backend/google.js'])
  assert.deepEqual(files.filter((f) => /ctx\.net/.test(code(f))).map(name), [])
  assert.deepEqual(files.filter((f) => /import\s*{[^}]*\bsend\b[^}]*}/.test(code(f))).map(name), ['backend/http.js'])
})

test('no page puts a text in as HTML, or a link where a browser finds it', () => {
  const root = fileURLToPath(new URL('../views', import.meta.url))
  const pages = readdirSync(root, { recursive: true }).filter((f) => /^chat.*\.(js|html)$/.test(f))
  assert.ok(pages.length >= 4)
  for (const f of pages) {
    const code = readFileSync(join(root, f), 'utf8')
    assert.doesNotMatch(code, /innerHTML|outerHTML|insertAdjacent|srcdoc|DOMParser|setHTML|parseHTML|document\.write|createContextualFragment|\.href\s*=(?!=)|cssText|\bon[a-z]+\s*=\s*["']/, f)
  }
})

test('what went wrong, by Google’s reasons, in our words', { timeout: 5000 }, async () => {
  const cases = [
    [401, 'authError', 'auth'],
    [403, 'accessNotConfigured', 'apiOff'],
    [403, 'SERVICE_DISABLED', 'apiOff'],
    [403, 'insufficientPermissions', 'scope'],
    [403, 'ACCESS_TOKEN_SCOPE_INSUFFICIENT', 'scope'],
    [403, 'rateLimitExceeded', 'busy'],
    [403, 'userRateLimitExceeded', 'busy'],
    [403, 'dailyLimitExceeded', 'busy'],
    [403, 'domainPolicy', 'refused'],
    [404, 'notFound', 'notFound'],
    [429, 'any', 'busy'],
    [500, 'backendError', 'busy'],
    [503, 'any', 'busy'],
    [400, 'any', 'bad'],
    [302, 'any', 'bad'],
    [403, detailed('SERVICE_DISABLED'), 'apiOff'],
    [403, detailed('ACCESS_TOKEN_SCOPE_INSUFFICIENT'), 'scope'],
    [429, detailed('RATE_LIMIT_EXCEEDED'), 'busy'],
    // Where Google has no reason of its own, by its words.
    [403, worded('Google Chat API has not been used in project 12345 before or it is disabled.'), 'apiOff'],
    [403, worded('Request had insufficient authentication scopes.'), 'scope'],
    [403, worded('This API is only available to Google Workspace users.'), 'personal'],
    [404, worded('Google Chat app not found. To create a Chat app, you must turn on the Chat API and configure the app.'), 'noApp'],
    [404, worded('Requested entity was not found.'), 'notFound'],
  ]
  for (const [status, reason, kind] of cases) {
    answer = () => (typeof reason === 'function' ? reason(status) : reasoned(status, reason))
    const e = await why(call('spaces', {}, { token }))
    assert.deepEqual([e.kind, e.status], [kind, status], `${status} ${reason}`)
  }
  answer = () => reasoned(429, 'any', { headers: { 'retry-after': '30' } })
  assert.equal((await why(call('spaces', {}, { token }))).retryMs, 30_000)
  answer = () => reasoned(503, 'any')
  assert.equal((await why(call('spaces', {}, { token }))).retryMs, undefined)
  answer = () => new Response('<html>a proxy’s page</html>', { status: 403 })
  assert.equal((await why(call('spaces', {}, { token }))).kind, 'refused')
})

test('Retry-After, as seconds and as a date', () => {
  const of = (more) => retryOf(new Headers(more))
  const date = 'Mon, 28 Dec 2026 12:00:00 GMT'
  assert.equal(of({}), undefined)
  assert.equal(of({ 'retry-after': '120' }), 120_000)
  // By Google's clock, not by this computer's.
  assert.equal(of({ 'retry-after': 'Mon, 28 Dec 2026 12:02:00 GMT', date }), 120_000)
  assert.equal(of({ 'retry-after': 'Mon, 28 Dec 2026 11:00:00 GMT', date }), 0)
  const soon = of({ 'retry-after': new Date(Date.now() + 60_000).toUTCString() })
  assert.ok(soon > 50_000 && soon <= 60_000, String(soon))
  for (const broken of ['', 'soon', '-5x', 'NaN']) assert.equal(of({ 'retry-after': broken, date }), undefined, broken)
  assert.equal(of({ 'retry-after': '99999999999' }), 86_400_000, 'a day at most')
})

test('an answer that is no JSON, is too long, never comes, or is given up', { timeout: 5000 }, async () => {
  answer = () => new Response('<html>')
  assert.equal((await why(call('spaces', {}, { token }))).kind, 'bad')
  answer = () => new Response(' '.repeat(2000))
  assert.equal((await why(call('spaces', {}, { token, maxBytes: 1000 }))).kind, 'bad')
  answer = () => {
    throw new TypeError(`error sending request for url (${API}spaces) with ${token}`)
  }
  assert.equal((await why(call('spaces', {}, { token }))).kind, 'network')
  const never = ({ signal }) => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason)))
  answer = never
  assert.match((await why(call('spaces', {}, { token, timeoutMs: 20 }))).message, /in time/)
  const stop = new AbortController()
  setTimeout(() => stop.abort(), 5)
  assert.equal((await why(call('spaces', {}, { token, signal: stop.signal }))).kind, 'cancelled')
  answer = () => new Response(null, { status: 204 })
  assert.deepEqual(await call('spaces', {}, { token }), {})
  // The People API says so of itself.
  answer = () => reasoned(403, 'SERVICE_DISABLED')
  assert.equal((await why(call('me', {}, { token }))).api, 'people')
  answer = () => new Response(new Uint8Array([1, 2, 3]))
  assert.deepEqual([...(await call('file', { file: 'a' }, { token }))], [1, 2, 3])
})
