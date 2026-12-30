// The sign-in and its settings page, against Google's stand-in (testkit/google): the person's own Google app, what can go wrong
// with it in plain words, and that no token, secret, address or message is left where it may be read.

import { AxeBuilder, expect, test, untilHosts } from './agentloft.ts'
import { CHAT, CLIENT, googleDaemon, type GoogleDaemon } from './google.ts'
import { allow, button, card, google, problem, saveClient, saveSecret, shots, signedIn, start, who } from './settings.ts'

test.use({ trace: { mode: 'retain-on-failure', snapshots: false } })

let g: GoogleDaemon
test.beforeEach(async () => {
  g = await googleDaemon()
})
test.afterEach(async () => {
  await g?.stop()
})

test('off until approved; then the page has the steps, and the sign-in is kept until Sign out', async ({ context, page }) => {
  test.setTimeout(90_000)
  const lines: string[] = []
  page.on('console', (m) => lines.push(m.text()))
  const { client, project, other } = await start(g, context, page)
  // The one who has no app yet: the steps are open, and Sign in says what is missing.
  await expect(card(page).getByText('Fill in the Chat app configuration.')).toBeVisible()
  await expect(button(page, 'Sign in')).toHaveCount(1)
  await shots(page, 'not-set-up')
  const { violations } = await new AxeBuilder({ page }).include('.sv').analyze()
  expect(violations).toEqual([])
  await button(page, 'Sign in').click()
  await expect(problem(page)).toContainText('The client ID or the client secret is missing')
  // The person learns before they begin that a client they have will do, and which account it takes.
  await expect(card(page).locator('#steps')).toContainText('for Gmail in agentloft or for cc-cockpit? You can use it again')
  await expect(card(page).locator('#steps')).toContainText('A personal Gmail account cannot be used.')
  const links = card(page).locator('#steps a')
  await expect(links).toHaveText(['New project', 'Google Chat API', 'People API', 'Configuration', 'Google Auth Platform', 'Data access', 'Clients'])
  const linked = context.waitForEvent('page')
  await links.filter({ hasText: 'Configuration' }).click()
  await (await linked).close()
  expect(other).toEqual(['https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat'])

  await saveClient(page)
  await expect(card(page).locator('#problem')).toBeHidden()
  const popup = await google(context, page)
  await expect(who(page)).toHaveText('Waiting for Google')
  const asked = g.google.last!
  expect([asked.get('scope'), asked.get('access_type'), asked.get('prompt'), asked.get('code_challenge_method'), asked.get('response_type')]).toEqual([
    ['chat.spaces.readonly', 'chat.messages.readonly', 'chat.users.readstate', 'directory.readonly'].map((s) => `https://www.googleapis.com/auth/${s}`).join(' '),
    'offline',
    'consent',
    'S256',
    'code',
  ])
  expect(popup.url()).not.toContain(CLIENT.secret)
  await allow(popup)
  await expect(who(page)).toHaveText('sam@harbor.example')
  await expect(card(page).locator('#what')).toHaveText('Signed in. Reads messages, and marks them read or unread.')
  await expect(card(page).locator('#problem')).toBeHidden()
  await page.reload()
  await expect(who(page)).toHaveText('sam@harbor.example')
  await expect(card(page).getByText('Fill in the Chat app configuration.')).toBeHidden()
  await expect.poll(async () => (await page.locator('.al-set-card.sv').boundingBox())!.height).toBeLessThan(150)
  await shots(page, 'signed-in')

  // After a stop of the backend it is still signed in, with a renewed token.
  await client.call('plugin.enable', { plugin: CHAT, project, on: false })
  await untilHosts(client, CHAT, (h) => h.every((x) => x.pid === undefined), 'the backend stops')
  await client.call('plugin.enable', { plugin: CHAT, project, on: true })
  await expect.poll(() => g.google.asked.map((a) => `${a.grant} ${a.answer}`)).toEqual(['authorization_code ok', 'refresh_token ok'])
  await page.reload()
  await expect(who(page)).toHaveText('sam@harbor.example')

  // Nothing private is where it could be read. What the list shows is kept in the plugin's storage, and nowhere else.
  const given = [CLIENT.secret, ...g.google.tokens, ...g.google.codes]
  expect([g.google.tokens.length, g.google.codes.length]).toEqual([3, 1])
  await expect.poll(() => g.written().some(([f, text]) => f.includes('agentloft.db') && text.includes('pizza today?'))).toBe(true)
  const files = g.written()
  for (const s of ['sam@harbor.example', ...given]) expect(files.filter(([, text]) => text.includes(s)).map(([f]) => f), 'a file has something private').toEqual([])
  const messages = ['pizza today?', 'Marek Novak', 'certificate expired', 'the retry report']
  for (const s of messages) expect(files.filter(([f, text]) => !f.includes('agentloft.db') && text.includes(s)).map(([f]) => f), 'a file has a message').toEqual([])
  for (const s of ['sam@harbor.example', ...messages, ...given]) expect(g.daemon.stderr().includes(s), 'the daemon wrote something private to stderr').toBe(false)
  const shown = [lines.join('\n'), await page.content(), await card(page).locator('html').innerHTML()].join('\n')
  for (const s of given) expect(shown.includes(s), 'the page has something private').toBe(false)

  await who(page).click()
  await button(page, 'Sign out').press('Enter')
  await expect(who(page)).toHaveText('Not signed in')
  await expect(button(page, 'Sign in')).toBeFocused()
  await page.reload()
  await expect(who(page)).toHaveText('Not signed in')
})

test('a box left unticked at Google is named; without the directory all works but some names', async ({ context, page }) => {
  await start(g, context, page)
  await saveClient(page)
  let popup = await google(context, page)
  await popup.getByLabel('chat.users.readstate').uncheck()
  await allow(popup)
  await expect(problem(page)).toContainText('A box was left unticked at Google')
  await expect(problem(page)).toContainText('“View and modify last read time for Google Chat conversations”')
  await expect(problem(page)).not.toContainText('directory')
  await expect(who(page)).toHaveText('Not signed in')
  await shots(page, 'a-box-unticked')

  popup = await google(context, page)
  await popup.getByLabel('directory.readonly').uncheck()
  await allow(popup)
  await expect(who(page)).toHaveText('sam@harbor.example')
  await expect(problem(page)).toContainText('Some people may have no name here')
  await expect(problem(page)).toContainText('See and download your organization’s Google Workspace directory')
  // Put right with one more press.
  await allow(await google(context, page))
  await expect(card(page).locator('#problem')).toBeHidden()
})

test('a personal account, and No at Google', async ({ context, page }) => {
  await start(g, context, page)
  await saveClient(page)
  g.answers({ me: { id: 'users/1', name: 'Sam Rivers', email: 'sam.rivers@gmail.com' }, fail: { status: 403, message: 'Made up: permission denied.' } })
  await allow(await google(context, page))
  await expect(problem(page)).toContainText('Google Workspace account')
  await expect(who(page)).toHaveText('Not signed in')
  await shots(page, 'personal')
  g.answers({ me: { id: 'users/1', name: 'Sam Rivers', email: 'sam@harbor.example' }, fail: undefined })

  const popup = await google(context, page)
  await popup.getByRole('link', { name: 'Cancel' }).click()
  await expect(problem(page)).toContainText('The sign-in was refused at Google')
  await expect(who(page)).toHaveText('Not signed in')
  await popup.close()
})

test('the Google Chat API off, the People API off, and a sign-in that ends', async ({ context, page }) => {
  // Each call renews, so an end at Google is met at the next one.
  g.google.expiresIn = 30
  await start(g, context, page)
  await signedIn(context, page)
  for (const [api, title, link] of [
    ['chat', 'The Google Chat API is off in your Google app', 'Open the Google Chat API'],
    ['people', 'The People API is off in your Google app', 'Open the People API'],
  ] as const) {
    g.answers({ fail: { api, status: 403, reason: 'SERVICE_DISABLED' } })
    await page.reload()
    await expect(problem(page)).toContainText(title)
    await expect(button(page, link)).toBeVisible()
    await expect(who(page)).toHaveText('sam@harbor.example')
    await shots(page, `${api}-off`)
    g.answers({ fail: undefined })
    await button(page, 'Check again').click()
    await expect(card(page).locator('#problem')).toBeHidden()
  }

  g.google.end()
  await page.reload()
  await expect(problem(page)).toContainText('Google ended the sign-in')
  await expect(who(page)).toHaveText('Not signed in')
  // The settings are kept: one press is enough.
  await allow(await google(context, page))
  await expect(who(page)).toHaveText('sam@harbor.example')
  await expect(card(page).locator('#problem')).toBeHidden()
})

test('a wrong client, one that is none, and a sign-in given up', async ({ context, page }) => {
  await start(g, context, page)
  await saveClient(page, { id: 'harbor' })
  await expect(problem(page)).toContainText('That is not a client ID')
  await saveClient(page, { secret: 'GOCSPX-another' })
  await allow(await google(context, page))
  await expect(problem(page)).toContainText('Google does not accept your client ID and client secret')

  // A client ID nobody has: Google says so on its own page, which never comes back.
  await saveClient(page, { id: `0${CLIENT.id}` })
  const popup = await google(context, page)
  await expect(popup.getByRole('heading')).toHaveText('Access blocked')
  await popup.close()
  await expect(card(page).locator('#what')).toContainText('If Google shows an error there, press Cancel')
  await button(page, 'Cancel').click()
  await expect(who(page)).toHaveText('Not signed in')
  // The page takes a second press at one place as part of a double click; a person is slower than this test.
  await page.waitForTimeout(700)
  await signedIn(context, page)
})

test('a new sign-in that fails leaves the earlier one, and has its own Sign in', async ({ context, page }) => {
  await start(g, context, page)
  await signedIn(context, page)
  const other = `7${CLIENT.id}`
  g.google.clients.set(other, 'GOCSPX-the-other-one')
  const idField = page.getByRole('textbox', { name: 'Client ID' })
  await idField.click()
  await idField.fill(other)
  await idField.press('Enter')
  await expect(problem(page)).toContainText('You changed the client ID')
  await allow(await google(context, page))
  await expect(problem(page)).toContainText('Google does not accept your client ID and client secret')
  await expect(who(page)).toHaveText('sam@harbor.example')
  await expect(button(page, 'Sign out')).toBeVisible()
  await saveSecret(page, 'GOCSPX-the-other-one')
  await who(page).hover()
  await expect(problem(page)).toContainText('You changed the client ID')
  await allow(await google(context, page))
  await expect(card(page).locator('#problem')).toBeHidden()
})

test('Google asks to wait: the page says until when, also once Google answers it again', async ({ context, page }) => {
  await start(g, context, page)
  await signedIn(context, page)
  g.answers({ fail: { status: 429, reason: 'RATE_LIMIT_EXCEEDED', retryAfter: '36000' } })
  await page.reload()
  await expect(problem(page)).toContainText('Google Chat asks to wait')
  await expect(problem(page)).toContainText(/agentloft looks again at .*\d\d:\d\d/)
  await shots(page, 'held-back')
  const { violations } = await new AxeBuilder({ page }).include('.sv').analyze()
  expect(violations).toEqual([])
  g.answers({ fail: undefined })
  await button(page, 'Check again').click()
  await page.reload()
  await expect(who(page)).toHaveText('sam@harbor.example')
  await expect(problem(page)).toContainText('agentloft looks again at')
})
