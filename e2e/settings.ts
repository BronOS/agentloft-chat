// The settings page, as a person uses it.

import { expect, freshProject, signInTrusted, test, type BrowserContext, type Page } from './agentloft.ts'
import { CHAT, CLIENT, type GoogleDaemon } from './google.ts'

export const card = (page: Page) => page.locator('iframe[title$="a view from Google Chat"]').contentFrame()
export const button = (page: Page, name: string) => card(page).getByRole('button', { name, exact: true })
export const who = (page: Page) => card(page).locator('#who')
export const problem = (page: Page) => card(page).getByRole('alert')

/** A picture of the page in light and in dark, for a person to look at. */
export async function shots(page: Page, name: string) {
  await page.mouse.move(1, 1)
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(card(page).locator('html')).toHaveAttribute('data-scheme', colorScheme)
    await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`), fullPage: true })
  }
  await page.emulateMedia({ colorScheme: null })
}

export async function start(g: GoogleDaemon, context: BrowserContext, page: Page) {
  const other = await g.browse(context)
  const client = await g.daemon.trusted()
  const { project } = await freshProject(g.daemon, client, 'chats', 1)
  await g.link(project)
  await page.setViewportSize({ width: 1100, height: 1700 })
  await signInTrusted(context, page, g.daemon)
  await page.goto(`${g.daemon.url}/settings/plugin/${CHAT}`)
  await expect(who(page)).toHaveText('Not signed in')
  return { client, project, other }
}

export async function saveClient(page: Page, { id = CLIENT.id, secret = CLIENT.secret }: { id?: string; secret?: string } = {}) {
  const idField = page.getByRole('textbox', { name: 'Client ID' })
  await idField.click()
  await idField.fill(id)
  await idField.press('Enter')
  await saveSecret(page, secret)
  // As a person comes to the card, which is told of no secret.
  await card(page).locator('#who').hover()
  await expect(card(page).locator('#what')).toContainText('Opens Google in your browser.')
}

export async function saveSecret(page: Page, secret: string) {
  const field = page.getByLabel('Client secret', { exact: true })
  await field.click()
  await field.fill(secret)
  await page.locator('.al-set-row', { has: field }).getByRole('button', { name: 'Save' }).click()
  await expect(field).toHaveAttribute('placeholder', 'Saved')
}

/** Presses Sign in; answers Google's page. */
export async function google(context: BrowserContext, page: Page, name = 'Sign in'): Promise<Page> {
  const opened = context.waitForEvent('page')
  await button(page, name).first().click()
  const popup = await opened
  await popup.waitForLoadState()
  return popup
}

export async function allow(popup: Page) {
  await popup.getByRole('link', { name: 'Continue' }).click()
  await popup.waitForURL(/127\.0\.0\.1/)
  await popup.close()
}

export async function signedIn(context: BrowserContext, page: Page) {
  await saveClient(page)
  await allow(await google(context, page))
  await expect(who(page)).toHaveText('sam@harbor.example')
}
