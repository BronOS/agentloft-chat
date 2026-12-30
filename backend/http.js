// The only way out to Google with the person's token. Each address the plugin can call is a row of ROUTES, built from one of two fixed
// origins, so nothing a message or an answer says can send the token elsewhere. All of them read, but for two: the last read time of a
// space and of a thread. `gate` looks at every request once more before it goes, whatever built it, and test/http.test.mjs goes
// through every row.
//
// None of the four scopes lets a program write, change or delete a message. `chat.users.readstate` is the one that changes something,
// and it is the read state alone: https://developers.google.com/workspace/chat/authenticate-authorize#chat-api-scopes

import { CHAT, PEOPLE, send } from './google.js'
import { isSpace, isThread, isUser, spaceOf } from './ids.js'
import { stamp } from './stamp.js'

const TIMEOUT_MS = 20_000
const MAX_BYTES = 8 * 1024 * 1024
/** Longer than any wait Google asks for, so that a broken header does not stop the plugin for good. */
const MAX_RETRY_MS = 24 * 3_600_000

/**
 * The only two searches ever made. Google refuses a time in the first one, although its reference has it ("Invalid filter query").
 * https://developers.google.com/workspace/chat/api/reference/rest/v1/spaces.messages/search
 */
const MENTIONS = JSON.stringify({ filter: 'annotations.user_mentions.user.name:"users/me" AND is_unread()', pageSize: 100, view: 'SEARCH_MESSAGES_VIEW_FULL' })
const OWN = JSON.stringify({ filter: 'sender.name = "users/me"', pageSize: 1 })

/**
 * Why a request failed. The message is ours: what Google wrote is not repeated, for it can name the person's project. `api`: `chat` or
 * `people`. `kind`: `auth` (the token is not taken), `apiOff`, `scope`, `personal` (an account Google Chat's API is not for), `noApp` (no
 * "Chat app configuration", which Google wants before it takes a mark), `refused`, `notFound`, `busy` (a limit, or a fault of
 * Google's: wait), `network`, `cancelled`, `bad` (an answer nobody can use), `unsafe` (never sent).
 */
export class ChatError extends Error {
  /** @param {string} kind @param {string} message @param {{ status?: number, retryMs?: number, api?: 'chat' | 'people' }} [more] */
  constructor(kind, message, more = {}) {
    super(message)
    this.name = 'ChatError'
    this.kind = kind
    this.status = more.status
    this.retryMs = more.retryMs
    this.api = more.api ?? 'chat'
  }
}

/**
 * Whether a failed call about one space, thread or file may say something about that alone. A limit, a wait Google asks for and a sign-in
 * that is not taken are about all calls.
 */
export const ofOne = (e) =>
  e instanceof ChatError && (['bad', 'refused', 'notFound', 'network'].includes(e.kind) || (e.kind === 'busy' && e.status >= 500 && e.retryMs === undefined))

const unsafe = (what) => new ChatError('unsafe', `${what}: nothing was sent`)
const checked = (ok, value, what) => {
  if (!ok(value)) throw unsafe(what)
  return value
}
const space = (v) => checked(isSpace, v, 'not a space of Google Chat’s')
const thread = (v) => checked(isThread, v, 'not a thread of Google Chat’s')
/** The name of an uploaded file's bytes: letters, and what base64 has besides. */
const FILE = /^[A-Za-z0-9_~=+-][A-Za-z0-9._~=+/-]{0,2047}$/
const isFile = (v) => typeof v === 'string' && FILE.test(v) && !v.includes('..') && !v.includes('//')
const TIME = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.(\d{6}|\d{9})Z$/
const readTo = (time) => JSON.stringify({ lastReadTime: checked((t) => t !== null && TIME.test(t), stamp(time), 'not a time') })

/** `?a=1&b=2`: a list is the same name again for each value, and what is `undefined` is left out. */
function query(values) {
  const q = new URLSearchParams()
  for (const [name, value] of Object.entries(values)) {
    for (const v of Array.isArray(value) ? value : [value]) if (v !== undefined) q.append(name, String(v))
  }
  return `?${q}`
}

/** Every address the plugin can call. */
const ROUTES = {
  /** spaces.list. The person's spaces, direct messages and group chats, 1,000 a page: { spaces, nextPageToken }. */
  spaces: { api: CHAT, method: 'GET', path: (a) => `/v1/spaces${query({ pageSize: a.one ? 1 : 1000, pageToken: a.page })}` },
  /** users.spaces.getSpaceReadState: { lastReadTime }. */
  spaceRead: { api: CHAT, method: 'GET', path: (a) => `/v1/users/me/${space(a.space)}/spaceReadState` },
  /** users.spaces.threads.getThreadReadState: { lastReadTime }, of 1970 for a thread the person does not follow. */
  threadRead: { api: CHAT, method: 'GET', path: (a) => `/v1/users/me/${thread(a.thread)}/threadReadState` },
  /**
   * spaces.messages.list. The newest messages of a space, or of one `thread` of it, and with `page` those before; `oldest`: the first ones. Google writes a message's
   * formatting in one of two ways, by what the person's Google app is set to, so the one that format.js reads is asked for.
   */
  messages: {
    api: CHAT,
    method: 'GET',
    path: (a) =>
      `/v1/${space(a.thread ? spaceOf(thread(a.thread)) : a.space)}/messages${query({
        pageSize: checked((n) => Number.isInteger(n) && n > 0 && n <= 1000, a.size, 'not a number of messages'),
        orderBy: a.oldest ? 'createTime ASC' : 'createTime DESC',
        filter: a.thread && `thread.name = ${a.thread}`,
        showDeleted: a.deleted ? true : undefined,
        pageToken: a.page,
        markupSyntax: 'MARKUP_SYNTAX_CHAT',
      })}`,
  },
  /** spaces.messages.search. What names the person and is not read, in all spaces: { results: [{ message, read }] }. No app's messages. */
  mentions: { api: CHAT, method: 'POST', path: () => '/v1/spaces/-/messages:search', body: () => MENTIONS },
  /** The same for one message of the person's own, which says who they are. */
  own: { api: CHAT, method: 'POST', path: () => '/v1/spaces/-/messages:search', body: () => OWN },
  /** media.download. The bytes of a file somebody put into a message. */
  file: { api: CHAT, method: 'GET', bytes: true, path: (a) => `/v1/media/${checked(isFile, a.file, 'not a file of Google Chat’s')}?alt=media` },
  /** people.get. Whose sign-in it is. */
  me: { api: PEOPLE, method: 'GET', path: () => `/v1/people/me${query({ personFields: 'names,emailAddresses' })}` },
  /** people.getBatchGet. The names of up to 200 people: { responses: [{ requestedResourceName, person }] }. */
  people: {
    api: PEOPLE,
    method: 'GET',
    path: (a) =>
      `/v1/people:batchGet${query({ resourceNames: a.users.map((u) => `people/${checked(isUser, u, 'not a person of Google Chat’s').slice(6)}`), personFields: 'names' })}`,
  },
  /** users.spaces.updateSpaceReadState: read up to `time`, and not after it. */
  setSpaceRead: { api: CHAT, method: 'PATCH', path: (a) => `/v1/users/me/${space(a.space)}/spaceReadState?updateMask=lastReadTime`, body: (a) => readTo(a.time) },
  /** users.spaces.threads.updateThreadReadState (since November 2026). */
  setThreadRead: { api: CHAT, method: 'PATCH', path: (a) => `/v1/users/me/${thread(a.thread)}/threadReadState?updateMask=lastReadTime`, body: (a) => readTo(a.time) },
}
export const ROUTE_NAMES = Object.keys(ROUTES)

const S = 'spaces/[A-Za-z0-9_-]{1,64}'
const T = 'threads/[A-Za-z0-9_.-]{1,80}'
/** What may go, whatever built it: by origin and method, the path, and the body where there is one. */
const ALLOWED = [
  { origin: CHAT, method: 'GET', path: new RegExp(`^/v1/(spaces|${S}/messages|users/me/${S}/(${T}/threadReadState|spaceReadState)|media/[A-Za-z0-9._~=+/-]{1,2048})$`) },
  { origin: CHAT, method: 'POST', path: /^\/v1\/spaces\/-\/messages:search$/, body: (b) => b === MENTIONS || b === OWN },
  {
    origin: CHAT,
    method: 'PATCH',
    path: new RegExp(`^/v1/users/me/${S}/(${T}/threadReadState|spaceReadState)$`),
    search: '?updateMask=lastReadTime',
    body: (b) => /^\{"lastReadTime":"[\d:.TZ-]{20,30}"\}$/.test(b),
  },
  { origin: PEOPLE, method: 'GET', path: /^\/v1\/people(\/me|:batchGet)$/ },
]

/** Refuses all but reading what is listed, and the two read times with a time for a body. */
export function gate({ method, url, body }) {
  let u
  try {
    u = new URL(url)
  } catch {
    throw unsafe('not an address')
  }
  // Written as it goes out, so that what is looked at here is what is asked for.
  const clean = url === u.href && !u.username && !u.password && !u.hash && !/%|\/\//.test(u.pathname)
  const may = clean && ALLOWED.find((a) => a.origin === u.origin && a.method === method && a.path.test(u.pathname))
  if (!may || (may.search !== undefined && u.search !== may.search)) throw unsafe('not an address this plugin may call')
  if (may.body ? typeof body !== 'string' || !may.body(body) : body !== undefined) throw unsafe('the read state is all this plugin changes')
}

/** The request of a route, checked: { method, url, body? }. */
export function requestOf(name, args = {}) {
  if (!Object.hasOwn(ROUTES, name)) throw unsafe('no such call')
  const route = ROUTES[name]
  const request = { method: route.method, url: `${route.api}${route.path(args)}` }
  if (route.body) request.body = route.body(args)
  gate(request)
  return request
}

/**
 * Calls a route with the person's access token, and answers its JSON, or the bytes of a file.
 * @param {string} name a key of ROUTES @param {object} args
 * @param {{ token: string, signal?: AbortSignal, timeoutMs?: number, maxBytes?: number }} o
 */
export async function call(name, args, { token, signal, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES }) {
  const { method, url, body } = requestOf(name, args)
  const api = ROUTES[name].api === PEOPLE ? 'people' : 'chat'
  const late = AbortSignal.timeout(timeoutMs)
  const headers = { authorization: `Bearer ${token}`, accept: ROUTES[name].bytes ? '*/*' : 'application/json' }
  if (body !== undefined) headers['content-type'] = 'application/json'
  let res, bytes
  try {
    // A redirect is never followed: the token would go along.
    res = await send(url, { method, headers, body, redirect: 'manual', signal: signal ? AbortSignal.any([signal, late]) : late })
    bytes = await read(res, maxBytes, api)
  } catch (e) {
    if (e instanceof ChatError) throw e
    if (signal?.aborted) throw new ChatError('cancelled', 'The request was given up.')
    // The cause is left out: it can name the address asked for.
    throw new ChatError('network', late.aborted ? 'Google Chat did not answer in time.' : 'Google Chat cannot be reached.', { api })
  }
  if (!res.ok) throw refusal(res, new TextDecoder().decode(bytes), api)
  if (ROUTES[name].bytes) return bytes
  if (!bytes.length) return {}
  try {
    const answer = JSON.parse(new TextDecoder().decode(bytes))
    if (typeof answer === 'object' && answer !== null) return answer
  } catch {
    // Said below.
  }
  throw new ChatError('bad', 'Google’s answer cannot be read.', { status: res.status, api })
}

async function read(res, max, api) {
  if (!res.body) return new Uint8Array()
  const reader = res.body.getReader()
  const chunks = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > max) {
      void reader.cancel().catch(() => {})
      throw new ChatError('bad', 'Google’s answer is too long.', { status: res.status, api })
    }
    chunks.push(value)
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer())
}

/**
 * An answer that is no success, by its status, Google's reasons and, where Google has no reason for it, its words.
 * https://github.com/googleapis/googleapis/blob/master/google/api/error_reason.proto has the names in capitals. "Chat app not found" is
 * what a mark is answered in a project without the Chat app configuration (seen in November 2026).
 */
function refusal(res, text, api) {
  const status = res.status
  const { reasons, words } = saidIn(text)
  const is = (...names) => reasons.some((r) => names.includes(r))
  const error = (kind, message, more) => new ChatError(kind, message, { status, api, ...more })
  if (status === 401) return error('auth', 'Google does not take the sign-in.')
  if (status === 429 || status >= 500 || (status === 403 && is('rateLimitExceeded', 'userRateLimitExceeded', 'dailyLimitExceeded', 'RATE_LIMIT_EXCEEDED'))) {
    return error('busy', 'Google Chat asks to wait.', { retryMs: retryOf(res.headers) })
  }
  if (status === 403 && (is('accessNotConfigured', 'SERVICE_DISABLED') || /has not been used in project|it is disabled/i.test(words))) {
    return error('apiOff', `The ${api === 'people' ? 'People' : 'Google Chat'} API is off in the Google app.`)
  }
  if (status === 403 && (is('insufficientPermissions', 'ACCESS_TOKEN_SCOPE_INSUFFICIENT') || /insufficient authentication scopes/i.test(words))) {
    return error('scope', 'The sign-in does not allow this.')
  }
  if (api === 'chat' && (status === 403 || status === 400) && /workspace (account|customer|user)|consumer account|only available to google workspace/i.test(words)) {
    return error('personal', 'Google Chat’s API is not for this account.')
  }
  if (api === 'chat' && status === 404 && /chat app not found/i.test(words)) return error('noApp', 'The Google app has no Chat app configuration.')
  if (status === 404) return error('notFound', 'It is no longer in Google Chat.')
  if (status === 403) return error('refused', 'Google refuses access.')
  return error('bad', `Google answered ${status}.`)
}

/**
 * How long `Retry-After` asks to wait, in ms: seconds, or a date (https://www.rfc-editor.org/rfc/rfc9110#field.retry-after).
 * A date is counted from the answer's own, since this computer's clock may be wrong.
 */
export function retryOf(headers) {
  const value = headers.get('retry-after')?.trim() ?? ''
  const wait = /^\d+$/.test(value) ? Number(value) * 1000 : Date.parse(value) - (Date.parse(headers.get('date') ?? '') || Date.now())
  return Number.isNaN(wait) ? undefined : Math.min(Math.max(wait, 0), MAX_RETRY_MS)
}

/** Google's reasons in an error's body (`errors[].reason` and `details[].reason`), and its words: to be told apart, never to be shown. */
function saidIn(text) {
  try {
    const { errors, details, message } = JSON.parse(text).error
    return { reasons: [errors, details].flatMap((list) => (Array.isArray(list) ? list.map((x) => x?.reason) : [])), words: String(message ?? '').slice(0, 1_000) }
  } catch {
    return { reasons: [], words: '' }
  }
}
