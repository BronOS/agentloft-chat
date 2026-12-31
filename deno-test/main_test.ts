// The backend against a fake ctx, with Google's stand-in in the place of backend/google.js (scripts/test.mjs puts it there): what the
// page asks and is told. Deno runs it (the node tests in test/ cannot import `agentloft:plugin`): `node scripts/test.mjs deno`.

import plugin from '../backend/main.ts'
import { SCOPES } from '../backend/account.js'
import { AUTH_URL, CHAT, send } from '../backend/google.js'
import { call } from '../backend/http.js'

function assertEquals(got: unknown, want: unknown) {
  const [a, b] = [JSON.stringify(got), JSON.stringify(want)]
  if (a !== b) throw new Error(`got ${a}, want ${b}`)
}

// deno-lint-ignore no-explicit-any -- the fake plays every handler's host side
type Handler = (...args: any[]) => any

const ID = '4821-harbor.apps.googleusercontent.com'
const token = (accessToken: string) => ({
  grant: 'G-1',
  accessToken,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  grantedScopes: Object.values(SCOPES),
})

const OWNER = { principal: { kind: 'device' }, client: 7, project: 'p1' }

/** A ctx that keeps its handlers, so a test can play the page and the host. */
async function started(kept: Record<string, string> = {}, before: { marks?: Map<string, unknown>; views?: { options: Record<string, unknown>; placement: number; title?: string; meta?: string | null }[] } = {}) {
  const on: Record<string, Handler> = {}
  const posted: unknown[] = []
  const secrets = new Map(Object.entries(kept))
  const marks = before.marks ?? new Map<string, unknown>()
  const asked: { provider: { authUrl: string }; done: (t: unknown) => void }[] = []
  const reg = { dispose() {} }
  let service: Record<string, Handler> = {}
  let settings: Record<string, unknown> = { clientId: ID, days: '7', minutes: 2, fullText: true }
  let onSettings: Handler = () => {}
  const logged: string[] = []
  /** The views opened, the buttons' states, and what was opened in the browser. */
  const views: { options: Record<string, unknown>; placement: number; title?: string; meta?: string | null; closed?: boolean }[] = before.views ?? []
  /** What is said of a view after it was opened. */
  const says = (v: (typeof views)[number]) => ({ setTitle: (t: string) => ((v.title = t), Promise.resolve()), setMeta: (m: string | null) => ((v.meta = m), Promise.resolve()) })
  const buttons: { label: string; busy: boolean; disabled: boolean; view: number }[] = []
  const links: { url: string; client: unknown }[] = []
  let refuseAgent = false
  const events: { project: string; event: string; data: { state?: { state: string } } }[] = []
  const ctx = {
    secrets: {
      get: (k: string) => Promise.resolve(secrets.get(k) ?? null),
      set: (k: string, v: string) => (secrets.set(k, v), Promise.resolve()),
      delete: (k: string) => (secrets.delete(k), Promise.resolve()),
    },
    storage: {
      app: {
        get: (k: string) => Promise.resolve(marks.has(k) ? { value: marks.get(k), revision: 1 } : null),
        set: (k: string, v: unknown) => (marks.set(k, v), Promise.resolve()),
        delete: (k: string) => (marks.delete(k), Promise.resolve()),
        list: ({ prefix }: { prefix: string }) =>
          Promise.resolve({ keys: [...marks.keys()].filter((k) => k.startsWith(prefix)).map((key) => ({ key, revision: 1 })) }),
      },
    },
    services: {
      provide: (name: string, impl: Record<string, Handler>) => ((service = impl), assertEquals(name, 'inbox-feed'), reg),
      // deno-lint-ignore no-explicit-any -- whatever the plugin sends
      emit: (_: string, event: string, data: any, { project }: { project: string }) => (events.push({ project, event, data }), Promise.resolve()),
    },
    projects: { watch: (h: Handler) => (h([{ id: 'p1' }, { id: 'p2' }]), Promise.resolve(reg)) },
    log: { warn: (line: string) => void logged.push(line) },
    settings: {
      get: () => Promise.resolve(settings),
      secret: () => Promise.resolve('GOCSPX-made-up'),
      watch: (h: Handler) => ((onSettings = h), h(settings), Promise.resolve(reg)),
    },
    oauth: {
      authorize: (provider: { authUrl: string }) => new Promise((done) => asked.push({ provider, done })),
      refresh: () => Promise.resolve(token('AT-2')),
      forget: () => Promise.resolve(),
    },
    blobs: { put: () => Promise.resolve({ $blob: 'b' }) },
    links: { open: (url: string, { client }: { client: unknown }) => (links.push({ url, client }), Promise.resolve()) },
    actions: {
      on: (id: string, h: Handler) => ((on[`action ${id}`] = h), reg),
      update: (id: string, { target, label, busy, disabled }: { target: { view: number }; label: string; busy: boolean; disabled: boolean }) => {
        if (id === 'read') buttons.push({ label, busy, disabled, view: target.view })
        return Promise.resolve()
      },
    },
    views: {
      open: (options: Record<string, unknown>) => {
        if (refuseAgent && options.sendTo) return Promise.reject(Object.assign(new Error('no such agent'), { code: 'refused' }))
        const v = { options, placement: views.length + 1 } as (typeof views)[number]
        views.push(v)
        return Promise.resolve({ placement: v.placement, ...says(v) })
      },
      list: () =>
        Promise.resolve(views.filter((v) => !v.closed).map((v) => ({ placement: v.placement, key: v.options.key, host: v.options.host, ...says(v), close: () => ((v.closed = true), Promise.resolve()) }))),
      onItemText: (view: string, h: Handler) => ((on[`text ${view}`] = h), reg),
      onMessage: (view: string, h: Handler) => ((on[view] = h), reg),
      watch: (view: string, h: Handler) => (view === 'chat' ? ((on.pages = h), h([])) : h([{ post: (m: unknown) => (posted.push(m), Promise.resolve()) }]), Promise.resolve(reg)),
    },
  }
  // deno-lint-ignore no-explicit-any -- a fake of the parts it uses
  await plugin.activate(ctx as any)
  return {
    ask: (m: unknown) => on.account!(m),
    posted,
    views,
    buttons,
    links,
    /** The agents there are, or none that is offered. */
    noAgent: () => (refuseAgent = true),
    /** What the conversation's page, its header's buttons and core ask. */
    chat: (m: unknown, page: object) => on.chat!(m, page),
    press: (id: string, view: number, from: object = OWNER) => on[`action ${id}`]!({ view }, from),
    text: (key: string, from: object = OWNER) => on['text chat']!({ key, placement: 1, from }),
    pages: (list: object[]) => on.pages!(list),
    secrets,
    asked,
    marks,
    events,
    logged,
    /** A call of Inbox's. */
    call: (method: string, args: unknown = {}, from: object = { principal: { kind: 'plugin', plugin: 'bronos.inbox' } }) => Promise.resolve().then(() => service[method]!(args, from)),
    set: (more: object) => onSettings(settings = { ...settings, ...more }),
  }
}
const listed = (p: { call: (method: string) => Promise<{ total: number; state: { state: string; text: string } }> }) => p.call('snapshot')
const KEPT = { account: JSON.stringify({ clientId: ID, grant: 'G-1' }) }
const DM = 'Direct message'
/** The list of testkit/google/google.json, as Inbox gets it. */
const ALL: string[] = ['Alerts', 'Backend', DM, 'Backend: staging is down again, certbot renew says the certificate expired', 'Ivo Petrov, Lena Fischer', 'Company news']
/** Until it is so. The stand-in reads a file for each answer, and how long that takes is this computer's business. */
async function until(what: string, so: () => boolean | Promise<boolean>) {
  for (const end = Date.now() + 20_000; Date.now() < end; await new Promise((go) => setTimeout(go, 2))) if (await so()) return
  throw new Error(`never: ${what}`)
}

Deno.test('the stand-in has the exports of the real one', async () => {
  assertEquals([CHAT, AUTH_URL.startsWith('http://accounts.google.com/')], ['https://chat.googleapis.com', true])
  // By its address, past the import map.
  const real = await Deno.readTextFile(new URL('../backend/google.js', import.meta.url))
  const standIn = await import('../backend/google.js')
  const names = [...real.matchAll(/^export const (\w+)/gm)].map((m) => m[1]).sort()
  assertEquals(Object.keys(standIn).sort(), names)
})

Deno.test('Sign in answers at once, and the page is told when it is done', async () => {
  const p = await started()
  const { account } = await p.ask({ do: 'signIn' })
  assertEquals([account.state, p.asked.length], ['waiting', 1])
  p.asked[0]!.done(token('AT-1'))
  await until('signed in, with a list', async () => (await listed(p)).state.state === 'ok' && (await listed(p)).total > 0)
  assertEquals(p.posted.at(-1), { account: { state: 'signedIn', email: 'sam@harbor.example', hasClient: true, problem: null } })
  assertEquals((await p.ask({ do: 'signOut' })).account.state, 'signedOut')
  assertEquals(p.secrets.size, 0)
})

Deno.test('a sign-in kept from before is looked at when the backend starts', async () => {
  const p = await started({ account: JSON.stringify({ clientId: ID, grant: 'G-1' }) })
  await until('the address is known', async () => (await p.ask({ do: 'look' })).account.email === 'sam@harbor.example')
})

Deno.test('a message that asks nothing it knows changes nothing', async () => {
  const p = await started()
  for (const m of [null, 'signIn', ['signIn'], {}, { do: 'delete' }, { do: { signIn: true } }]) {
    assertEquals((await p.ask(m)).account.state, 'signedOut')
  }
  assertEquals(p.asked.length, 0)
})

Deno.test('a read time goes to Google, and a space that is gone says so', async () => {
  const time = async () => {
    const res = await send(`${CHAT}/v1/users/me/spaces/DMdana/spaceReadState`, { method: 'GET', headers: { authorization: 'Bearer AT-1' } })
    return (await res.json()).lastReadTime
  }
  const was = await time()
  await call('setSpaceRead', { space: 'spaces/DMdana', time: '2020-01-01T00:00:00Z' }, { token: 'AT-1' })
  assertEquals(await time(), '2020-01-01T00:00:00.000000Z')
  await call('setSpaceRead', { space: 'spaces/DMdana', time: was }, { token: 'AT-1' })
  const gone = await call('setSpaceRead', { space: 'spaces/gone', time: was }, { token: 'AT-1' }).catch((e) => e)
  assertEquals(gone.kind, 'notFound')
})

Deno.test('Inbox takes the list, marks and reads a conversation, and hears of it in every project', async () => {
  const p = await started(KEPT)
  await until('the list is read', async () => (await listed(p)).total === ALL.length && (await listed(p)).state.text === '')
  const page = await p.call('snapshot')
  assertEquals(page.items.map((i: { title: string }) => i.title), ALL)
  assertEquals([page.total, page.state.state], [ALL.length, 'ok'])
  assertEquals([...new Set(p.events.map((e) => e.project))].sort(), ['p1', 'p2'])
  assertEquals(await p.call('describe'), { name: 'Google Chat', scope: 'Unread chats, and read ones of the last 7 days', gives: 'items', can: ['open', 'setRead', 'refresh', 'content', 'signIn'] })
  const { id, rev } = page.items.find((i: { title: string }) => i.title === DM)
  assertEquals((await p.call('content', { id, rev })).parts.length, 5)
  const told = p.events.length
  assertEquals(await p.call('setRead', { ids: [id], read: true }), { done: [id], refused: [] })
  await until('both projects heard', () => p.events.length >= told + 2)
  assertEquals(p.events.slice(told).map((e) => e.event), ['items', 'items'])
  await plugin.deactivate?.()
  // What is kept has the first words of the newest message, and none of the others.
  assertEquals([p.marks.has('list'), JSON.stringify([...p.marks.values()]).includes('I deploy it after lunch')], [true, false])
  assertEquals(p.logged, [])
  assertEquals((await p.ask({ do: 'signOut' })).account.state, 'signedOut')
  assertEquals((await p.call('snapshot')).total, 0)
  await until('nothing is kept', () => ![...p.marks.keys()].some((k) => k === 'list' || k.startsWith('part/')))
})

Deno.test('a guest gets nothing, whichever plugin the call came through', async () => {
  const p = await started(KEPT)
  for (const from of [{ principal: { kind: 'plugin', plugin: 'bronos.inbox' }, guest: 'read' }, { principal: { kind: 'guest' } }]) {
    for (const method of ['describe', 'snapshot', 'setRead', 'content', 'signIn', 'open']) {
      assertEquals((await p.call(method, {}, from).catch((e) => e)).code, 'refused')
    }
  }
  for (const from of [{ principal: { kind: 'guest' } }, { principal: { kind: 'device' }, guest: 'read' }]) {
    const page = { instance: 'i', placement: 1, from, post: () => Promise.resolve() }
    for (const ask of [() => p.chat({ do: 'hello', chat: 'spaces/DMdana' }, page), () => p.text('spaces/DMdana', from), () => p.press('read', 1, from), () => p.press('web', 1, from)]) {
      assertEquals((await Promise.resolve().then(ask).catch((e) => e)).code, 'refused')
    }
  }
  assertEquals([p.asked.length, p.views.length, p.links.length], [0, 0, 0])
})

Deno.test('open: one view for a conversation, with the agent asked for or the person’s pick; its page, its buttons and its text', async () => {
  const p = await started(KEPT)
  await until('the list is read', async () => (await listed(p)).total === ALL.length)
  const bad = [null, {}, { id: 7, where: 'tab', agent: null }, { id: 'spaces/DMdana', where: 'zone', agent: null }, { id: 'spaces/DMdana', where: 'tab', agent: 7 }]
  for (const args of bad) assertEquals((await p.call('open', args).catch((e) => e)).code, 'badParams')
  for (const id of ['../x', 'spaces/ffff', '']) assertEquals((await p.call('open', { id, where: 'tab', agent: null }).catch((e) => e)).code, 'notFound')
  assertEquals(p.views.length, 0)
  // An earlier test may have read it.
  await p.call('setRead', { ids: ['spaces/DMdana'], read: false })

  assertEquals(await p.call('open', { id: 'spaces/DMdana', where: 'overlay', agent: 'claude' }), null)
  const [{ options, meta }] = p.views as [(typeof p.views)[number]]
  const { params, ...rest } = options as { params: { chat: string; account: string } }
  const key = `${params.account}:spaces/DMdana`
  assertEquals(rest, { view: 'chat', host: 'overlay', key, title: 'Dana Wells', focus: 'take', sendTo: { newTab: { agent: 'claude' } } })
  assertEquals([params.chat, typeof params.account, meta], ['spaces/DMdana', 'string', undefined])

  // deno-lint-ignore no-explicit-any -- what a page is told
  const told: any[] = []
  const page = { instance: 'i1', placement: 1, from: OWNER, post: (m: unknown) => (told.push(m), Promise.resolve()) }
  p.pages([page])
  let head = p.chat({ do: 'hello', chat: params.chat, account: params.account }, page)
  await until('the conversation is there', () => (head = told.findLast((m) => m.head)?.head ?? head).state === 'ready')
  assertEquals([head.title, head.messages.length], ['Dana Wells', 5])
  // Nothing can be marked before the page has said what it has drawn.
  await p.press('read', 1)
  assertEquals([p.buttons.at(-1)?.disabled, p.views[0]!.closed], [true, undefined])
  p.chat({ do: 'saw', chat: params.chat, upTo: head.upTo }, page)
  for (const m of [null, 7, { do: 'body' }, { do: 'hello', chat: '../x' }, { do: 'delete', chat: 'spaces/DMdana' }]) assertEquals(p.chat(m, page) ?? null, null)
  assertEquals((await p.text(key)).startsWith('A conversation in Google Chat, the oldest message first: Dana Wells'), true)

  assertEquals(p.buttons.at(-1), { label: 'Mark read', busy: false, disabled: false, view: 1 })
  await p.press('web', 1)
  assertEquals(p.links, [{ url: 'https://chat.google.com/dm/DMdana?cls=11&authuser=sam%40harbor.example', client: 7 }])
  await p.press('web', 99)
  await p.press('read', 99)
  assertEquals(p.links.length, 1)
  await p.press('read', 1)
  assertEquals([p.buttons.at(-1)?.label, p.views[0]!.closed], ['Mark unread', true])

  // An agent that is not offered leaves the pick to the person. In a tab one that is read stays.
  p.noAgent()
  await p.call('open', { id: 'spaces/DMdana', where: 'tab', agent: 'nobody' })
  assertEquals([p.views.length, p.views[1]!.options.host, p.views[1]!.options.sendTo], [2, 'tab', undefined])
  const tab = { ...page, instance: 'i2', placement: 2 }
  p.pages([tab])
  const shown = p.chat({ do: 'hello', chat: params.chat, account: params.account }, tab)
  p.chat({ do: 'saw', chat: params.chat, upTo: shown.upTo }, tab)
  await p.press('read', 2)
  await p.press('read', 2)
  assertEquals([p.buttons.at(-1)?.label, p.views[1]!.closed], ['Mark unread', undefined])

  // With the account the name of who it is with goes too.
  assertEquals(p.views[1]!.title, 'Dana Wells')
  await p.ask({ do: 'signOut' })
  await until('the title is gone', () => p.views[1]!.title === 'Conversation')
  assertEquals(p.views[1]!.meta, null)
  assertEquals(p.logged, [])
  await plugin.deactivate?.()
})

Deno.test('Inbox starts the sign-in, and a sync says how it ended', async () => {
  const p = await started()
  const told = p.events.length
  const from = { principal: { kind: 'plugin', plugin: 'bronos.inbox' } }
  assertEquals((await p.call('signIn', {}, { ...from, handed: 7 })).started, true)
  assertEquals(p.asked.length, 1)
  // Without the person's click nothing is started, and the one that waits goes on.
  assertEquals([(await p.call('signIn', {}, from)).started, p.asked.length], [false, 1])
  p.asked[0]!.done(token('AT-1'))
  await until('a sync', () => p.events.slice(told).filter((e) => e.event === 'sync').at(-1)?.data.state?.state === 'ok')
})

Deno.test('a stop right after another account signed in: at the next start the tabs lose the names of the one before', async () => {
  const account = (owner: string) => ({ account: JSON.stringify({ clientId: ID, grant: 'G-1', email: 'sam@harbor.example', owner }) })
  const marks = new Map<string, unknown>()
  const p = await started(account('O-1'), { marks })
  await until('it is known whose they are', () => [...marks.values()].includes('O-1'))
  await plugin.deactivate?.()
  const tab = () => ({ options: { key: 'O-1:spaces/DMdana', host: 'tab' }, placement: 1, title: 'Dana Wells', meta: 'x' })
  const same = await started(account('O-1'), { marks, views: [tab()] })
  await until('it runs', async () => (await listed(same)).total === ALL.length)
  assertEquals(same.views[0]!.title, 'Dana Wells')
  await plugin.deactivate?.()
  const other = await started(account('O-2'), { marks, views: [tab()] })
  await until('the title is gone', () => other.views[0]!.title === 'Conversation' && other.views[0]!.meta === null)
  await plugin.deactivate?.()
  assertEquals(p.logged, [])
})
