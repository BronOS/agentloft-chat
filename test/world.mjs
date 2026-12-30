// The whole source on this computer: the plugin's account, list and feed as they are, over the stand-in Google
// (testkit/google/chat.js), with a clock the test moves and a reader that follows as Inbox does (agentloft's testkit/inbox-feed/reader.js).
import { load } from '../testkit/agentloft.mjs'
import { Chat } from '../testkit/google/chat.js'
import { call } from '../backend/http.js'
import { Chats } from '../backend/chats.js'
import { Source } from '../backend/source.js'
import { ID, rig } from './rig.mjs'

const { Reader } = await load('testkit/inbox-feed/reader.js')

export const START = Date.parse('2026-12-28T12:00:00Z')
export const MINUTE = 60_000
export const DAY = 86_400_000

/** A clock that stands still until a test moves it. */
export class Clock {
  wall = START
  run = 0
  timers = new Set()
  now = () => this.wall
  steady = () => this.run
  after(ms, then) {
    const timer = { at: this.run + ms, then }
    this.timers.add(timer)
    return () => this.timers.delete(timer)
  }
  /** Goes to the next timer, but no further than `end`. Answers whether there was one. */
  next(end) {
    const timer = [...this.timers].filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0]
    const to = timer?.at ?? end
    this.wall += Math.max(to - this.run, 0)
    this.run = Math.max(to, this.run)
    if (timer) this.timers.delete(timer)
    timer?.then()
    return Boolean(timer)
  }
}

/** `ctx.storage.app`, in memory: copies in and out, 1 MiB a value. `fail(op, key)` throws where a test wants it. */
export class Store {
  data = new Map()
  did = []
  fail = () => {}
  async #do(op, key, work) {
    this.did.push(`${op} ${key}`)
    this.fail(op, key)
    return work()
  }
  get = (k) => this.#do('get', k, () => (this.data.has(k) ? { value: JSON.parse(this.data.get(k)), revision: 1 } : null))
  set = (k, v) =>
    this.#do('set', k, () => {
      const json = JSON.stringify(v)
      if (new TextEncoder().encode(json).length > 1_048_576) throw new Error('tooLarge')
      this.data.set(k, json)
    })
  delete = (k) => this.#do('delete', k, () => void this.data.delete(k))
  list = ({ prefix = '' } = {}) => this.#do('list', prefix, () => ({ keys: [...this.data.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key })) }))
}

const worlds = new Map()
// http.js calls it with the token of the world it is for, so what an earlier test left running stays in its own.
globalThis.fetch = (url, init) => worlds.get(/AT-(\w+)/.exec(init.headers.authorization)[1])(url, init)

let count = 0
export function world({ google = new Chat(), values = {}, store = new Store(), kept = { clientId: ID, grant: 'G-1', user: 'users/1', email: 'sam@harbor.example', name: 'Sam Rivers', owner: 'O-0' }, projects = ['p1'], clock = new Clock() } = {}) {
  const token = `w${++count}`
  const r = rig({ kept })
  const w = {
    r,
    /** Google's token for this world: a new sign-in is given it. */
    accessToken: `AT-${token}`,
    google,
    store,
    clock,
    /** Requests to Google: { name, id, at, body }. */
    asked: [],
    /** Before and after Google answers: a test waits there, or answers itself. */
    before: async () => {},
    after: async () => {},
    /** What went out: { project, event, data }. */
    events: [],
    onEmit: () => {},
    warned: [],
    problems: 0,
    values: { days: '7', minutes: 2, fullText: true, ...values, clientId: ID },
  }
  google.now = clock.now
  google.me.email ||= 'sam@harbor.example'
  Object.defineProperty(r, 'now', { get: clock.now })
  r.refresh = async () => r.token(`AT-${token}`)
  worlds.set(token, async (url, init) => {
    const u = new URL(url)
    const [, thread, read] = /(\/threads\/[^/]+)?\/(space|thread)ReadState$/.exec(u.pathname) ?? []
    const filter = u.searchParams.get('filter')
    const name = read
      ? `${init.method === 'PATCH' ? 'set' : ''}${init.method === 'PATCH' ? read[0].toUpperCase() + read.slice(1) : read}Read`
      : init.method === 'POST'
        ? (init.body.includes('is_unread') ? 'mentions' : 'own')
        : { '/v1/spaces': 'spaces', '/v1/people/me': 'me', '/v1/people:batchGet': 'people' }[u.pathname] ?? (u.pathname.startsWith('/v1/media/') ? 'file' : 'messages')
    const id = name === 'file' ? u.pathname.slice(10) : filter ? filter.replace('thread.name = ', '') : `${/spaces\/[^/]+/.exec(u.pathname)?.[0] ?? ''}${thread ?? ''}`
    const call = { name, id, at: clock.run, body: init.body && JSON.parse(init.body) }
    w.asked.push(call)
    const instead = await w.before({ ...call, url, init })
    init.signal?.throwIfAborted()
    const answer = instead ?? google.answer(url, init)
    const later = await w.after({ ...call, init, answer })
    init.signal?.throwIfAborted()
    return later ?? answer
  })
  r.google = (token, name, signal, args, o) => call(name, args, { ...o, token, signal })
  // The opened conversations, and what agentloft is asked for them.
  w.labels = new Map()
  w.titles = new Map()
  w.chats = new Chats({
    account: r.account,
    source: () => w.source,
    time: clock,
    put: async (bytes, type) => ({ $blob: `${type}/${bytes.length}` }),
    label: (placement, state) => void w.labels.set(placement, state),
    title: (placement, title) => void w.titles.set(placement, title),
  })
  /** A window that shows a conversation, with what it was told. */
  w.page = (id, { instance = `i${++count}`, placement = instance, owner = r.account.owner } = {}) => {
    const page = { instance, placement, told: [], draws: true, post: async (m) => (page.told.push(JSON.parse(JSON.stringify(m))), page.drew(m.head)) }
    // As views/chat/chat.js: what is on it is said, a little later.
    page.drew = async (head) => {
      await null
      if (page.draws && head?.state === 'ready') w.chats.saw(page, head.upTo)
    }
    page.head = () => page.told.findLast((m) => m.head)?.head ?? page.first
    page.first = JSON.parse(JSON.stringify(w.chats.hello(page, id, owner)))
    void page.drew(page.first)
    return page
  }
  w.source = new Source({
    account: r.account,
    chats: w.chats,
    storage: store,
    emit: async (project, event, data) => {
      await w.onEmit(project, event, data)
      const copy = JSON.parse(JSON.stringify(data))
      w.events.push({ project, event, data: copy })
      w.readers[project]?.event(event, copy)
    },
    time: clock,
    warn: (what) => w.warned.push(what),
    changed: () => w.problems++,
    refusal: (code, message, more = {}) => Object.assign(new Error(message), { code, ...more }),
    random: () => 0,
  })
  r.changed = () => (w.source.accountChanged(), w.chats.accountChanged())
  r.held = (ms) => w.source.hold(ms)
  w.readers = Object.fromEntries(projects.map((p) => [p, new Reader(async (_, args) => JSON.parse(JSON.stringify(w.source.snapshot(args))))]))
  w.reader = w.readers[projects[0]]
  /** Until nothing moves any more without the clock. */
  w.settle = async () => {
    for (let still = 0, was = ''; still < 5; ) {
      for (let n = 0; n < 5; n++) await new Promise(setImmediate)
      const now = [w.asked.length, store.did.length, w.events.length, clock.timers.size].join()
      still = now === was ? still + 1 : 0
      was = now
    }
  }
  /** Lets time pass. */
  w.pass = async (ms) => {
    const end = clock.run + ms
    await w.settle()
    while (clock.next(end)) await w.settle()
  }
  w.set = (more) => {
    Object.assign(w.values, more)
    w.source.settings(w.values)
  }
  w.begin = async () => {
    r.values = w.values
    r.account.settings(w.values)
    w.source.settings(w.values)
    await r.account.start()
    await w.source.start()
    w.source.projects(projects)
    await w.settle()
  }
  /** The same computer and Google after a stop. */
  w.again = async ({ stop = true } = {}) => {
    if (stop) await w.source.stop()
    const next = new Clock()
    next.wall = clock.wall
    return world({ google, store, values: w.values, kept: JSON.parse(r.kept), projects, clock: next })
  }
  w.names = () => w.asked.map((a) => a.name)
  w.count = (name) => w.asked.filter((a) => a.name === name).length
  w.item = (id) => w.reader.items.get(id)
  return w
}

/** A gate: `await gate` waits until `gate.open()`. */
export function gate() {
  let open
  const g = new Promise((go) => (open = go))
  return Object.assign(g, { open })
}
