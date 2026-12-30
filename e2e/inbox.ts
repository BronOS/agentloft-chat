// The real Inbox in the test's agentloft, from a copy, as a person finds it.

import { cpSync } from 'node:fs'
import { join } from 'node:path'
import { INBOX_REPO } from '../testkit/inbox.mjs'
import { expect, inStrip, test, type Page, type PluginId, type ProjectId } from './agentloft.ts'
import type { GoogleDaemon } from './google.ts'

export const INBOX = 'bronos.inbox' as PluginId
export const inbox = (page: Page) => page.locator('.vframe:not([hidden]) iframe[title$="a view from Inbox"]').contentFrame()
export const chat = (page: Page) => page.locator('.vframe:not([hidden]) iframe[title$="a view from Google Chat"]').contentFrame()
export const row = (page: Page, text: string) => inbox(page).getByRole('listitem').filter({ hasText: text })
export const toast = (page: Page, text: string) => inbox(page).locator('.al-toast', { hasText: text })
export const badge = (page: Page) => inStrip(page, 'right', /Inbox/).locator('.al-badge')
export const over = (page: Page) => page.locator('dialog.ovl[open]')

export async function linkInbox(g: GoogleDaemon, project: ProjectId, page: Page) {
  const dir = join(g.daemon.home, 'plugins', INBOX)
  for (const part of ['plugin.json', 'backend', 'views']) cpSync(join(INBOX_REPO, part), join(dir, part), { recursive: true })
  const trusted = await g.daemon.trusted()
  const { stage } = await trusted.call('plugin.link', { path: dir })
  await trusted.call('plugin.approve', { stage, enableIn: project })
  const button = inStrip(page, 'right', /Inbox/)
  await expect(button).toContainText('new')
  await button.click()
}

/** Pictures in light and in dark, for a person to look at. */
export async function shots(page: Page, name: string) {
  for (const colorScheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme })
    await expect(inbox(page).locator('html')).toHaveAttribute('data-scheme', colorScheme)
    await page.screenshot({ path: test.info().outputPath(`${name}-${colorScheme}.png`) })
  }
  await page.emulateMedia({ colorScheme: null })
}
