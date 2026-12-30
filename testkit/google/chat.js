// A Google Chat that answers as the references of the Chat API and the People API say, for the calls the plugin makes. It is held in
// memory, and a test changes it while it is read. Everything in it is made up.
//
// https://developers.google.com/workspace/chat/api/reference/rest and https://developers.google.com/people/api/rest have each method. What
// is not in there was seen by the cc-cockpit plugin in 2026: the search of mentions refuses a filter with a time and leaves apps' messages
// out, a thread nobody follows has a read time of 1970, a direct message says it has threads, and a mark in a project without the Chat app
// configuration is answered 404, "Google Chat app not found".

const CHAT = 'https://chat.googleapis.com'
const PEOPLE = 'https://people.googleapis.com'
const MINUTE = 60_000
const NEVER = '1970-01-01T00:00:00Z'
const MENTIONS = 'annotations.user_mentions.user.name:"users/me" AND is_unread()'
const OWN = 'sender.name = "users/me"'

export const json = (status, body, headers = {}) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } })
/** https://cloud.google.com/apis/design/errors */
export const no = (status, reason, message = 'Made up.', headers) =>
  json(status, { error: { code: status, message, status: 'MADE_UP', ...(reason ? { details: [{ '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason }] } : {}) } }, headers)

/** Of times with up to nine digits of a second. */
const later = (a, b) => nanos(a) > nanos(b)
const nanos = (t) => {
  const [, sec, part = ''] = /^(.*?)(?:\.(\d+))?Z$/.exec(t)
  return BigInt(Date.parse(`${sec}Z`)) * 1_000_000n + BigInt(part.padEnd(9, '0'))
}

export class Chat {
  /** The person: { id, name, email }. */
  me = { id: 'users/1', name: 'Sam Rivers', email: '' }
  /** Names the People API knows, by id. */
  people = {}
  /** What `ago` counts from. */
  now = () => Date.now()
  /** The bytes of uploaded files, by their resource name. */
  files = {}
  /** Every call: { name, id, body }. */
  asked = []
  /** No "Chat app configuration" in the project. */
  noApp = false
  /** At most so many spaces and messages a page, whatever is asked for. */
  pageSize = 1_000
  /** Threads whose read time Google does not take. */
  deaf = new Set()
  #spaces = new Map()
  #n = 0

  /** @param {number} ago minutes */
  time(ago, micros = 0) {
    return `${new Date(this.now() - ago * MINUTE).toISOString().slice(0, -1)}${String(micros).padStart(3, '0')}Z`
  }

  /**
   * Adds a space or puts another in its place: { id, type?, threaded?, title?, uri?, read?, seen?, messages? }. `read`: up to so many
   * minutes ago, `null` for never; `seen`: the same by thread, for those the person follows.
   */
  space({ id, type = 'SPACE', threaded = type === 'SPACE', title = '', uri, read = null, seen = {}, messages = [] }) {
    const name = `spaces/${id}`
    this.#spaces.set(name, {
      space: {
        name,
        spaceType: type,
        spaceThreadingState: threaded || type !== 'SPACE' ? 'THREADED_MESSAGES' : 'UNTHREADED_MESSAGES',
        ...(title ? { displayName: title } : {}),
        spaceUri: uri ?? `https://chat.google.com/${type === 'SPACE' ? 'room' : 'dm'}/${id}?cls=11`,
      },
      read: read === null ? null : this.time(read),
      seen: Object.fromEntries(Object.entries(seen).map(([t, ago]) => [`${name}/threads/${t}`, this.time(ago)])),
      messages: [],
    })
    for (const m of messages) this.say(id, m)
    return this
  }

  /**
   * A message: { id?, from, ago, text?, thread?, reply?, names?, mentions?, app?, more? }. `thread`: the id of its thread, else it begins one;
   * `mentions`: ids of who is named, 'all' for everybody; `more`: fields of the message as Google has them. Answers its last part.
   */
  say(space, { id, from, ago = 0, text = '', thread, reply = thread !== undefined, mentions = [], app = '', named = true, more = {} }) {
    const s = this.#spaces.get(`spaces/${space}`)
    const own = id ?? `m${++this.#n}`
    const t = thread ?? own
    const part = reply ? `${t}.${own}` : `${t}.${t}`
    const user = from === 'me' ? this.me.id : from
    const name = user === this.me.id ? this.me.name : app || this.people[user]
    s.messages = s.messages.filter((m) => m.name !== `spaces/${space}/messages/${part}`)
    s.messages.push({
      name: `spaces/${space}/messages/${part}`,
      sender: { name: user, type: app ? 'BOT' : 'HUMAN', ...(name && named ? { displayName: name } : {}) },
      createTime: this.time(ago, (s.messages.length * 7) % 1000),
      ...(text ? { text, formattedText: text } : {}),
      thread: { name: `spaces/${space}/threads/${t}` },
      space: { name: `spaces/${space}` },
      ...(reply ? { threadReply: true } : {}),
      ...(mentions.length ? { annotations: mentions.map((m) => ({ type: 'USER_MENTION', userMention: { type: 'MENTION', user: { name: m === 'me' ? this.me.id : m === 'all' ? 'users/all' : m, type: 'HUMAN' } } })) } : {}),
      ...more,
    })
    s.messages.sort((a, b) => (later(a.createTime, b.createTime) ? 1 : -1))
    return part
  }

  /** Changes a message, or with `null` deletes it. */
  edit(space, part, change) {
    const m = this.#spaces.get(`spaces/${space}`).messages.find((x) => x.name.endsWith(`/${part}`))
    if (change) return Object.assign(m, { lastUpdateTime: this.time(0) }, change)
    for (const k of ['text', 'formattedText', 'annotations', 'attachment', 'cardsV2']) delete m[k]
    return Object.assign(m, { deleteTime: this.time(0), deletionMetadata: { deletionType: 'CREATOR' } })
  }

  leave(space) {
    this.#spaces.delete(`spaces/${space}`)
  }

  /** The person reads in Google Chat itself: a space, or a thread of it, up to so many minutes ago. */
  read(space, ago, thread) {
    const s = this.#spaces.get(`spaces/${space}`)
    if (thread) s.seen[`spaces/${space}/threads/${thread}`] = this.time(ago)
    else s.read = this.time(ago)
  }

  /** What Google Chat itself would show unread: the last parts of messages. */
  unread(space) {
    const s = this.#spaces.get(`spaces/${space}`)
    return s.messages.filter((m) => !m.deleteTime && m.sender.name !== this.me.id && this.#isNew(s, m)).map((m) => m.name.split('/').at(-1))
  }

  #isNew(s, m) {
    const since = m.threadReply && s.space.spaceType === 'SPACE' ? (s.seen[m.thread.name] ?? (m.annotations ? (s.read ?? NEVER) : '9999-01-01T00:00:00Z')) : (s.read ?? NEVER)
    return later(m.createTime, since)
  }

  /** @param {string} url @param {{ method: string, body?: string }} init @returns {Response} */
  answer(url, { method, body }) {
    const u = new URL(url)
    const q = u.searchParams
    const ask = body === undefined ? undefined : JSON.parse(body)
    const path = u.pathname
    const route = (name, id, work) => {
      this.asked.push({ name, ...(id ? { id } : {}), ...(ask ? { body: ask } : {}), ...(q.size ? { q: q.toString() } : {}) })
      return work()
    }
    if (u.origin === PEOPLE && method === 'GET') {
      if (path === '/v1/people/me') {
        const { id, name, email } = this.me
        const metadata = { primary: true }
        return route('me', '', () => json(200, { resourceName: id.replace('users/', 'people/'), names: [{ metadata, displayName: name }], ...(email ? { emailAddresses: [{ metadata, value: email }] } : {}) }))
      }
      if (path !== '/v1/people:batchGet') return no(404)
      const asked = q.getAll('resourceNames')
      return route('people', '', () =>
        json(200, {
          responses: asked.map((r) => {
            const name = this.people[r.replace('people/', 'users/')]
            return { requestedResourceName: r, httpStatusCode: name ? 200 : 404, ...(name ? { person: { resourceName: r, names: [{ metadata: { primary: true }, displayName: name }] } } : {}) }
          }),
        }))
    }
    if (u.origin !== CHAT) return no(404)
    if (method === 'GET' && path === '/v1/spaces') return route('spaces', '', () => this.#list(q))
    if (method === 'POST' && path === '/v1/spaces/-/messages:search') return route(ask.filter === OWN ? 'own' : 'mentions', '', () => this.#search(ask))
    const media = /^\/v1\/media\/(.+)$/.exec(path)?.[1]
    if (method === 'GET' && media) return route('file', media, () => (this.files[media] ? new Response(Uint8Array.from(atob(this.files[media]), (c) => c.charCodeAt(0))) : no(404)))
    const [, me, id, thread, what] = /^\/v1\/(users\/me\/)?(spaces\/[^/]+)(?:\/(threads\/[^/]+))?\/(messages|spaceReadState|threadReadState)$/.exec(path) ?? []
    const s = this.#spaces.get(id)
    if (!what || (what === 'messages') === Boolean(me)) return no(404)
    if (what === 'messages') return route('messages', q.get('filter') ? q.get('filter').replace('thread.name = ', '') : id, () => (s ? this.#messages(s, q) : no(404)))
    const name = thread ? `${id}/${thread}` : id
    const kind = thread ? 'threadRead' : 'spaceRead'
    if (method === 'GET') return route(kind, name, () => (s ? this.#state(s, thread && name) : no(404)))
    if (method !== 'PATCH') return no(404)
    return route(thread ? 'setThreadRead' : 'setSpaceRead', name, () => {
      if (this.noApp) return no(404, '', 'Google Chat app not found. To create a Chat app, you must turn on the Chat API and configure the app in the Google Cloud console.')
      if (!s) return no(404)
      if (q.get('updateMask') !== 'lastReadTime' || nanos(ask.lastReadTime) < 0n) return no(400)
      const now = this.time(0)
      const at = later(ask.lastReadTime, now) ? now : ask.lastReadTime
      if (!thread) {
        // "If the lastReadTime is after the latest message create time, it is coerced to it."
        const newest = s.messages.findLast((m) => !m.threadReply || s.space.spaceType !== 'SPACE')?.createTime
        s.read = newest && later(at, newest) ? newest : at
      } else if (!this.deaf.has(name)) s.seen[name] = at
      return this.#state(s, thread && name)
    })
  }

  #state(s, thread) {
    const name = `users/me/${thread || s.space.name}/${thread ? 'threadReadState' : 'spaceReadState'}`
    const at = thread ? (s.seen[thread] ?? NEVER) : s.read
    return json(200, { name, ...(at ? { lastReadTime: at } : {}) })
  }

  #list(q) {
    const from = Number(q.get('pageToken') ?? 0)
    const size = Math.min(Number(q.get('pageSize') ?? 100), 1_000, this.pageSize)
    const all = [...this.#spaces.values()]
    const spaces = all.slice(from, from + size).map((s) => ({ ...s.space, ...(s.messages.length ? { lastActiveTime: s.messages.at(-1).createTime } : {}) }))
    return json(200, { ...(spaces.length ? { spaces } : {}), ...(from + size < all.length ? { nextPageToken: String(from + size) } : {}) })
  }

  #messages(s, q) {
    if (q.get('markupSyntax') !== 'MARKUP_SYNTAX_CHAT') return no(400)
    const thread = /^thread\.name = (.+)$/.exec(q.get('filter') ?? '')?.[1]
    let all = s.messages.filter((m) => (!thread || m.thread.name === thread) && (q.get('showDeleted') === 'true' || !m.deleteTime))
    if (q.get('orderBy') === 'createTime DESC') all = all.toReversed()
    const from = Number(q.get('pageToken') ?? 0)
    const size = Math.min(Number(q.get('pageSize') ?? 25), 1_000, this.pageSize)
    const messages = all.slice(from, from + size)
    return json(200, { ...(messages.length ? { messages } : {}), ...(all.length > from + size ? { nextPageToken: String(from + size) } : {}) })
  }

  #search({ filter, pageSize }) {
    const all = [...this.#spaces.values()].flatMap((s) => s.messages.filter((m) => !m.deleteTime).map((m) => ({ s, m }))).sort((a, b) => (later(a.m.createTime, b.m.createTime) ? -1 : 1))
    const is = {
      [OWN]: ({ m }) => m.sender.name === this.me.id,
      [MENTIONS]: ({ s, m }) => m.sender.type !== 'BOT' && this.#isNew(s, m) && (m.annotations ?? []).some((a) => a.userMention?.user.name === this.me.id),
    }[filter]
    // "Invalid filter query", as for one with a time.
    if (!is) return no(400)
    const results = all.filter(is).slice(0, pageSize).map(({ s, m }) => ({ message: m, read: !this.#isNew(s, m) }))
    return json(200, results.length ? { results } : {})
  }
}
