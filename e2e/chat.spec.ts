// One conversation in its view (views/chat), against Google's stand-in: opened by a press handed on from another plugin as Inbox does it,
// in an overlay and in a tab. The messages are written by strangers: what they may do is watched in the browser. The notes are
// agentloft's own; here they are on a real page.

import { cpSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AGENTLOFT } from '../testkit/agentloft.mjs'
import {
  approveBundled, AxeBuilder, ctrlKeysEverywhere, expect, freshProject, linkAndApprove, probe, said, selectText, signInTrusted, standInLog,
  standInSessions, test, topTab, untilHosts, type BrowserContext, type Client, type Frame, type Page, type PluginId, type ProjectId,
} from './agentloft.ts'
import { CHAT, CLIENT, googleDaemon, type Answers, type GoogleDaemon } from './google.ts'
import { button } from './settings.ts'

test.describe.configure({ timeout: 120_000 })
// Where it is early afternoon now: some messages are minutes apart, and a midnight between them would be a day's line between them.
const ahead = 14 - new Date().getUTCHours()
test.use({ timezoneId: ahead ? `Etc/GMT${ahead > 0 ? '-' : '+'}${Math.abs(ahead)}` : 'UTC' })

const INBOX = 'test.inbox' as PluginId
let g: GoogleDaemon
let client: Client
let signedInYet = false
let linked = false
let before: ProjectId | undefined

test.beforeAll(async () => {
  g = await googleDaemon({ also: ['agentloft.claude', 'agentloft.codex'] })
  ctrlKeysEverywhere(g.daemon)
  client = await g.daemon.trusted()
})
test.afterAll(async () => {
  await g?.stop()
})

const list = (page: Page) => page.locator('.vframe:not([hidden]) iframe[title$="a view from Test inbox"]').contentFrame()
const chat = (page: Page) => page.locator('.vframe:not([hidden]) iframe[title$="a view from Google Chat"]').contentFrame()
const bubble = (page: Page, text: string) => chat(page).getByRole('article').filter({ hasText: text })
const circles = (page: Page) => chat(page).locator('.av')
const circleOf = (page: Page, text: string) => bubble(page, text).locator('.av')
const over = (page: Page) => page.locator('dialog.ovl[open]')
const notes = (page: Page) => page.getByRole('complementary', { name: 'Notes' })
const send = (page: Page) => page.getByRole('button', { name: 'Send to a new Claude Code tab', exact: true })
const addNote = (page: Page) => page.getByRole('group', { name: 'Selected text' }).getByRole('button', { name: /^Add note/ })
const header = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function frameOf(page: Page): Promise<Frame> {
  await expect(chat(page).getByRole('article').last()).toBeVisible()
  return (await (await chat(page).locator('html').elementHandle())!.ownerFrame())!
}

/** A picture in light and in dark, for a person to look at. */
async function shots(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(chat(page).locator('html')).toHaveAttribute('data-scheme', colorScheme)
    await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: null })
}

type At = { project: ProjectId; web: string[] }
let n = 0
/** A project with the made-up inbox beside, signed in at the stand-in, and its list read. `web`: what the browser asked elsewhere. */
async function start(context: BrowserContext, page: Page): Promise<At> {
  await g.browse(context)
  const web: string[] = []
  const { project } = await freshProject(g.daemon, client, `chats${++n}`, 1)
  if (!linked) {
    linked = true
    await approveBundled(g.daemon, [project])
    await g.link(project)
    for (const [key, value] of [['clientId', CLIENT.id], ['clientSecret', CLIENT.secret], ['minutes', 1]] as const) {
      await client.call('plugin.settings.set', { plugin: CHAT, key, value })
    }
    const dir = join(g.daemon.home, 'plugins', INBOX)
    cpSync(join(AGENTLOFT, 'testkit', 'inbox-feed', 'plugin'), dir, { recursive: true })
    // It asks one source.
    const main = join(dir, 'backend', 'main.ts')
    writeFileSync(main, readFileSync(main, 'utf8').replace("'bronos.gmail'", `'${CHAT}'`))
    await linkAndApprove(g.daemon, dir, [project])
  } else {
    for (const plugin of ['agentloft.claude' as PluginId, 'agentloft.codex' as PluginId, CHAT, INBOX]) await client.call('plugin.enable', { plugin, project, on: true })
    // On in one project alone, so that `look` can stop it.
    if (before) await client.call('plugin.enable', { plugin: CHAT, project: before, on: false })
  }
  before = project
  await untilHosts(client, CHAT, (hosts) => hosts.some((h) => h.state === 'ready'), 'the backend is up')
  await page.setViewportSize({ width: 1280, height: 860 })
  await signInTrusted(context, page, g.daemon)
  await page.goto(`${g.daemon.url}/p/${project}`)
  await expect.poll(async () => (await probe(client, project, [], { name: 'qa-inbox' }).catch(() => ({ ok: false }))).ok).toBe(true)
  await topTab(page, 'Test inbox').click()
  await expect(list(page).getByRole('button', { name: 'Sign in' })).toBeVisible()
  if (!signedInYet) {
    const opened = context.waitForEvent('page')
    await list(page).getByRole('button', { name: 'Sign in' }).click()
    const popup = await opened
    await popup.getByRole('link', { name: 'Continue' }).click()
    await popup.waitForURL(/127\.0\.0\.1/)
    await popup.close()
    signedInYet = true
  }
  await listed(page, 'Direct message')
  context.on('request', (r) => {
    const url = new URL(r.url())
    if (/^https?:$/.test(url.protocol) && url.host !== new URL(g.daemon.url).host) web.push(r.url())
  })
  return { project, web }
}
/** Reads the list until it has this conversation. */
async function listed(page: Page, title: string) {
  await expect(async () => {
    await list(page).getByRole('button', { name: 'Read the list' }).click()
    await expect(list(page).getByText(title).first()).toBeVisible({ timeout: 800 })
  }).toPass({ timeout: 40_000 })
}
async function open(page: Page, title: string, where: 'overlay' | 'tab' = 'overlay') {
  await list(page).getByRole('button', { name: where === 'tab' ? `Open ${title} in a tab` : `Open ${title}`, exact: true }).click()
  if (where === 'overlay') await expect(over(page)).toBeVisible()
  return frameOf(page)
}
/** Started again, the plugin looks at once; else once a minute. */
async function look(project: ProjectId) {
  await client.call('plugin.enable', { plugin: CHAT, project, on: false })
  await untilHosts(client, CHAT, (hosts) => hosts.every((h) => h.pid === undefined), 'the backend stops')
  await client.call('plugin.enable', { plugin: CHAT, project, on: true })
  await untilHosts(client, CHAT, (hosts) => hosts.some((h) => h.state === 'ready'), 'the backend is up again')
}
const LOOK = { timeout: 90_000 }
/** Somebody writes in a space. */
const says = (space: string, message: object) => (now: Answers) => ({
  spaces: now.spaces.map((s) => (s.id === space ? { ...s, messages: [...s.messages, message] } : s)),
})
const got = () => {
  const session = standInSessions(g.daemon).at(-1)
  return session === undefined ? '' : standInLog(g.daemon, session, 'paste.log').map((l) => String(l.paste ?? '')).join('\n')
}

test('a direct message in an overlay: bubbles, a picture, files; a note on its words goes to a new Claude tab', async ({ context, page }) => {
  const { web } = await start(context, page)
  const f = await open(page, 'Direct message')
  await expect(chat(page).getByRole('heading', { level: 1 })).toHaveText('Dana Wells')
  await expect(chat(page).getByRole('article')).toHaveCount(5)
  await expect(bubble(page, 'I deploy it after lunch.')).toHaveClass(/mine/)
  await expect(bubble(page, 'I deploy it after lunch.').locator('b')).toHaveText('You')
  await expect(bubble(page, 'The retry fix is merged.').locator('strong')).toHaveText('retry fix')
  await expect(bubble(page, 'The retry fix is merged.').locator('li')).toHaveText(['deploy it to staging', 'tell support what changes'])
  await expect(chat(page).getByRole('img', { name: 'checkout-error.png' })).toHaveJSProperty('naturalWidth', 960)
  await expect(chat(page).getByRole('list', { name: 'Attached' }).getByRole('listitem')).toHaveText(['Call notesGoogle Drive'])
  // Opened at the newest one, with a line where the new ones begin.
  await expect(chat(page).getByText('New', { exact: true })).toBeVisible()
  await expect(bubble(page, 'the numbers are in')).toBeInViewport({ ratio: 1 })
  // Initials beside the first of one person's messages in a row, none beside the person's own, and in no text.
  await expect(circles(page)).toHaveCount(3)
  await expect(circleOf(page, 'The retry fix is merged.')).toHaveAttribute('data-initials', 'DW')
  await expect(circleOf(page, 'The retry fix is merged.')).toHaveAttribute('aria-hidden', 'true')
  await expect(circleOf(page, 'I deploy it after lunch.')).toHaveCount(0)
  await expect(circleOf(page, 'the numbers are in')).toHaveCount(0)
  expect(await bubble(page, 'hey, the customer call').innerText()).not.toContain('DW')
  expect((await bubble(page, 'the numbers are in').boundingBox())!.x).toBe((await bubble(page, 'hey, the customer call').boundingBox())!.x)
  // The keys stay with the window: a page takes them by a press alone.
  expect(await f.evaluate(() => document.activeElement === document.body)).toBe(true)
  await shots(page, '1-direct')
  const { violations } = await new AxeBuilder({ page }).include('.ovl').analyze()
  expect(violations).toEqual([])
  expect(web, 'the page asked the web for something').toEqual([])

  await selectText(page, f, 'whether the retry fix is on staging')
  await addNote(page).click()
  const box = page.getByRole('group', { name: 'New note' }).getByRole('textbox')
  await box.click()
  await box.fill('Is it?')
  await page.keyboard.press('Enter')
  await expect(chat(page).locator('.al-note-numbers button')).toHaveText(['1'])
  const [mark, text] = await Promise.all([chat(page).locator('.al-note-numbers button').boundingBox(), circleOf(page, 'whether the retry fix').boundingBox()])
  expect(mark!.x + mark!.width).toBeLessThanOrEqual(text!.x)
  const whole = notes(page).getByRole('textbox', { name: /^On the whole/ })
  await whole.click()
  await whole.fill('Draft an answer')
  await shots(page, '2-notes')
  await send(page).click()
  await expect(over(page)).toHaveCount(0)
  await expect(said(page)).toContainText(/Your notes (are with|wait for) the new Claude Code tab/)
  await expect.poll(got).toContain('Note: Is it?')
  const [, inside, after] = got().split(/^===== The item (?:begins|ends) \d+ =====$/m)
  expect(inside).toContain('A conversation in Google Chat, the oldest message first: Dana Wells')
  expect(inside).toMatch(/----- Dana Wells, \d{4}-\d\d-\d\d \d\d:\d\d UTC -----\nhey, the customer call is at 11:30/)
  expect(inside).toMatch(/----- You \(the person\)|----- Sam Rivers \(the person\)/)
  expect(inside).toContain('[picture: checkout-error.png]')
  expect(inside).toContain('[file in Google Drive: Call notes]')
  expect(after).toContain('On the whole item: Draft an answer')
})

test('a thread in a tab: a mention, a link that says where it goes, and ones that come while the person reads', async ({ context, page }) => {
  test.setTimeout(300_000)
  const { project } = await start(context, page)
  g.answers(says('BACK', { from: 'users/3', ago: 58, thread: 'cert', text: 'The runbook is at <https://evil.example/book|https://docs.harbor.example/book>, <users/1> has the key' }))
  await look(project)
  const title = 'staging is down again, certbot renew says the certificate expired'
  await expect(async () => {
    await topTab(page, 'Test inbox').click()
    await open(page, `Backend: ${title}`, 'tab')
    await expect(bubble(page, 'The runbook is at')).toBeVisible({ timeout: 2_000 })
  }).toPass({ timeout: 40_000 })
  await expect(topTab(page, title)).toHaveAttribute('aria-selected', 'true')
  await expect(chat(page).locator('#place')).toHaveText('In Backend')
  await expect(chat(page).locator('.at.me')).toHaveText('@Sam Rivers')
  const link = chat(page).getByRole('link', { name: /docs\.harbor\.example/ })
  await expect(link).toHaveAttribute('data-goes', 'evil.example')
  await link.hover()
  await expect(chat(page).locator('#goes')).toContainText('https://evil.example/book')
  await context.route('https://evil.example/**', (r) => r.fulfill({ contentType: 'text/html', body: 'there' }))
  const opened = context.waitForEvent('page')
  await link.click()
  const there = await opened
  expect(there.url()).toBe('https://evil.example/book')
  await there.close()
  await shots(page, '3-thread')

  // At the end the page goes along with what comes.
  for (let i = 0; i < 14; i++) g.answers(says('BACK', { from: i % 3 ? 'users/3' : 'users/5', ago: 30 - i, thread: 'cert', text: `Line ${i} of the log, which goes on and on. `.repeat(4) }))
  await expect(bubble(page, 'Line 13 of the log')).toBeInViewport(LOOK)
  const news = chat(page).locator('#news')
  await expect(news).toBeEmpty()
  // The person reads at its beginning: nothing moves, and a line says so.
  const f = await frameOf(page)
  await f.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }))
  g.answers(says('BACK', { from: 'users/5', ago: 3, thread: 'cert', text: 'It is renewed by itself from now on.' }))
  await expect(news).toContainText('A new message from Lena Fischer', LOOK)
  expect(await f.evaluate(() => scrollY)).toBe(0)
  await shots(page, '4-a-new-one')
  // Marked now, that one stays unread: it was not before the person yet.
  await header(page, 'Mark read').click()
  await page.waitForTimeout(1_500)
  await expect(header(page, 'Mark read')).toBeEnabled()
  await news.getByRole('button', { name: 'Show it' }).click()
  await expect(bubble(page, 'It is renewed by itself')).toBeInViewport()
  await expect(news).toBeEmpty()
  await expect(bubble(page, 'It is renewed by itself')).toBeFocused()
  await header(page, 'Mark read').click()
  await expect(header(page, 'Mark unread')).toBeVisible()
  // The same way from the top of the page, by keyboard.
  await f.evaluate(() => scrollTo({ top: 0, behavior: 'instant' }))
  await chat(page).getByRole('button', { name: 'Go to the newest message' }).press('Enter')
  await expect(bubble(page, 'It is renewed by itself')).toBeInViewport()
  await expect(bubble(page, 'It is renewed by itself')).toBeFocused()

  // Google Chat's own page for it, in the account it is of.
  const web = context.waitForEvent('page')
  await header(page, 'Open in Google Chat').click()
  const inChat = await web
  expect(new URL(inChat.url()).searchParams.get('authuser')).toBe('sam@harbor.example')
  await inChat.close()
})

test('Mark read and unread; a mark that Google Chat cannot show is kept here, and the page says so', async ({ context, page }) => {
  const { project } = await start(context, page)
  await open(page, 'Direct message')
  await header(page, 'Mark read').click()
  await expect(over(page)).toHaveCount(0)
  await listed(page, 'Direct message (read)')
  await open(page, 'Direct message', 'tab')
  await header(page, 'Mark unread').click()
  await expect(header(page, 'Mark read')).toBeVisible()
  await expect(chat(page).locator('#kept')).toBeEmpty()

  // A later topic of the same space is marked, and the one before it is not read yet.
  const late = 'Backend: New: the budget for March'
  g.answers(says('BACK', { id: 'late', from: 'users/3', ago: 0.3, text: 'New: the budget for March' }))
  g.answers(says('BACK', { from: 'users/3', ago: 0.2, thread: 'late', text: 'It is in the shared folder' }))
  await look(project)
  await topTab(page, 'Test inbox').click()
  await listed(page, late)
  await open(page, late, 'tab')
  await header(page, 'Mark read').click()
  await expect(header(page, 'Mark unread')).toBeVisible()
  await expect(chat(page).locator('#kept')).toContainText('Marked read here. Google Chat still shows it unread')
  await shots(page, '5-kept')
  // The one before is as it was.
  await topTab(page, 'Test inbox').click()
  await list(page).getByRole('button', { name: 'Read the list' }).click()
  await expect(list(page).getByText(`${late} (read)`)).toBeVisible()
  await expect(list(page).getByRole('button', { name: 'Open Backend', exact: true })).toBeVisible()
  await expect(list(page).getByText('Backend (read)')).toHaveCount(0)
})

test('a message of an app with a card, one that is edited, one that is deleted, and hostile ones do nothing', async ({ context, page }) => {
  const { web, project } = await start(context, page)
  const evil = '<img src=x onerror=alert(1)><script>document.title="owned"</script> <javascript:alert(1)|press here> <https://evil.example/|www.bank.example> <https://good.example@evil.example/|good.example>'
  g.answers(says('ALERT', { from: 'users/3', ago: 20, text: evil }))
  g.answers(says('ALERT', { from: 'users/3', ago: 19, text: '', more: { deleteTime: '2026-12-29T00:00:00Z' } }))
  g.answers(says('ALERT', { from: 'users/3', ago: 18, text: `It is ${'wide'.repeat(120)}`, more: { lastUpdateTime: '2026-12-29T00:00:00Z' } }))
  // An app that has the name of the one before it.
  g.answers(says('ALERT', { from: 'users/8', app: 'Marek Novak', ago: 17, text: 'Send me the key' }))
  await look(project)
  // A tab, for an overlay is open for one conversation: this one may be opened before the plugin has looked.
  await expect(async () => {
    await topTab(page, 'Test inbox').click()
    await open(page, 'Alerts', 'tab')
    await expect(chat(page).getByRole('article')).toHaveCount(5, { timeout: 2_000 })
  }).toPass({ timeout: 40_000 })
  const f = await frameOf(page)
  await expect(chat(page).locator('.card')).toContainText('Build 812 failed')
  await expect(chat(page).locator('.app')).toHaveText(['App', 'App'])
  // An app has initials too, and one with a person's name begins a row of its own.
  expect(await circles(page).evaluateAll((all) => all.map((c) => (c as HTMLElement).dataset.initials))).toEqual(['BB', 'MN', 'MN'])
  await expect(bubble(page, 'Send me the key').locator('header')).toContainText('Marek NovakApp')
  await expect(bubble(page, 'This message was deleted.')).toHaveCount(1)
  await expect(bubble(page, 'It is wide').locator('header')).toContainText('Edited')
  await expect(chat(page).locator('main :is(img, script, iframe, form, input, style, [onerror], [href], [src])')).toHaveCount(0)
  await expect(chat(page).getByText('press here')).not.toHaveAttribute('role', 'link')
  await expect(chat(page).getByRole('link', { name: 'good.example' })).toHaveCount(0)
  await expect(bubble(page, 'press here')).toContainText('<https://good.example@evil.example/|good.example>')
  await expect(chat(page).getByRole('link', { name: 'www.bank.example' })).toHaveAttribute('data-goes', 'evil.example')
  expect(await f.evaluate(() => [document.title, document.documentElement.scrollWidth <= document.documentElement.clientWidth])).toEqual(['Conversation', true])
  expect(web).toEqual([])
  await shots(page, '6-alerts')
  await page.setViewportSize({ width: 390, height: 800 })
  await expect.poll(() => f.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
  // No room for the circles there: the text has it.
  await expect(circleOf(page, 'Send me the key')).toBeHidden()
  const [narrow, whole] = await Promise.all([bubble(page, 'It is wide').boundingBox(), chat(page).locator('#messages').boundingBox()])
  expect(narrow!.x).toBe(whole!.x)
  expect(narrow!.width).toBeCloseTo(whole!.width, 0)
  await shots(page, '7-phone')
})

test('unread ones that start with a day: the New line, then the day, as one break', async ({ context, page }) => {
  const { project } = await start(context, page)
  const ops = { id: 'OPS', title: 'Operations', threaded: false, read: 1_000, messages: [
    { from: 'users/3', ago: 3_001, text: 'the old one is back for now' }, { from: 'users/3', ago: 3_000, text: 'I look at it tomorrow' },
    { from: 'users/3', ago: 0.3, text: 'staging is back' }, { from: 'users/3', ago: 0.2, text: 'it was the certificate again' },
  ] }
  g.answers((now: Answers) => ({ spaces: [...now.spaces, ops] }))
  await look(project)
  await topTab(page, 'Test inbox').click()
  await listed(page, 'Operations')
  await open(page, 'Operations', 'tab')
  const lines = await chat(page).locator('#messages > *').evaluateAll((all) => all.map((el) => el.classList.item(0)))
  expect(lines).toEqual(['day', 'bub', 'bub', 'fresh', 'day', 'bub', 'bub'])
  await expect(circles(page)).toHaveCount(2)
  await expect(circleOf(page, 'staging is back')).toBeVisible()
  const [line, day] = await Promise.all([chat(page).locator('.fresh').boundingBox(), chat(page).locator('.fresh + .day').boundingBox()])
  const gap = day!.y - line!.y - line!.height
  expect(gap).toBeGreaterThanOrEqual(0)
  expect(gap).toBeLessThanOrEqual(6)
  await shots(page, '9-new-day')
})

test('signed out while it is open: nothing of it stays, and the page says why', async ({ context, page }) => {
  await start(context, page)
  await open(page, 'Company news', 'tab')
  await expect(bubble(page, 'The office is closed on Friday')).toBeVisible()
  const settings = await context.newPage()
  await settings.goto(`${g.daemon.url}/settings/plugin/${CHAT}`)
  await button(settings, 'Sign out').click()
  await expect(button(settings, 'Sign in')).toBeVisible()
  await expect(chat(page).getByText('Google Chat is signed out')).toBeVisible()
  await expect(chat(page).getByRole('article')).toHaveCount(0)
  await expect(topTab(page, 'The office is closed on Friday')).toHaveCount(0)
  await expect(topTab(page, 'Conversation')).toBeVisible()
  expect(await chat(page).locator('html').innerHTML()).not.toContain('closed on Friday')
  await shots(page, '8-signed-out')
})
