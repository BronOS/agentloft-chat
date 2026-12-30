// The plugin's picture in Settings (screenshot.png, 1600 x 1000): a conversation in a tab beside Inbox. Everybody in it is made up.

import { join } from 'node:path'
import { PLUGIN } from '../../testkit/agentloft.mjs'
import { approveBundled, expect, freshProject, signInTrusted, test } from '../agentloft.ts'
import { CHAT, CLIENT, googleDaemon } from '../google.ts'
import { chat, inbox, linkInbox, over, row, toast } from '../inbox.ts'
import { allow } from '../settings.ts'

/** It is about eleven in the morning there, whenever this runs. */
const east = (11 - new Date().getUTCHours() + 24) % 24
const timezoneId = east > 12 ? `Etc/GMT+${24 - east}` : `Etc/GMT-${east}`
test.use({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.25, colorScheme: 'light', timezoneId })
test.setTimeout(120_000)

test('screenshot.png', async ({ context, page }) => {
  const g = await googleDaemon({ also: ['agentloft.claude', 'agentloft.codex'] })
  try {
    const client = await g.daemon.trusted()
    g.answers((now) => ({
      spaces: now.spaces.map((s) =>
        s.id !== 'BACK' ? s : {
          ...s,
          read: 200,
          seen: { cert: 100 },
          messages: [
            { id: 'cert', from: 'users/3', ago: 190, text: 'staging is down again, `certbot renew` says the certificate expired' },
            { from: 'users/4', ago: 180, thread: 'cert', text: 'Same here. The renewal ran on Friday and *failed*:\n```\nTimeout during connect (likely firewall problem)\n```' },
            { from: 'me', ago: 120, thread: 'cert', text: 'Looking at it. Port 80 was closed with the new rules.' },
            { from: 'users/3', ago: 62, thread: 'cert', text: 'staging is back, it was the certificate again' },
            { from: 'users/3', ago: 60, thread: 'cert', text: '<users/1> can you make sure that it renews by itself next time? What we know is in <https://docs.harbor.example/certificates|the runbook>' },
          ],
        }),
    }))
    await g.browse(context)
    const { project } = await freshProject(g.daemon, client, 'harbor', 1)
    await approveBundled(g.daemon, [project])
    await signInTrusted(context, page, g.daemon)
    await page.goto(`${g.daemon.url}/p/${project}`)
    await linkInbox(g, project, page)
    await g.link(project)
    for (const [key, value] of [['clientId', CLIENT.id], ['clientSecret', CLIENT.secret]] as const) await client.call('plugin.settings.set', { plugin: CHAT, key, value })
    const opened = context.waitForEvent('page')
    await inbox(page).getByRole('button', { name: 'Sign in to Google Chat', exact: true }).click()
    await allow(await opened)
    await row(page, 'can you make sure').locator('.open').click()
    await over(page).getByRole('button', { name: 'Move to a tab' }).click()
    await expect(over(page)).toHaveCount(0)
    await expect(chat(page).getByRole('article')).toHaveCount(5)
    await expect(toast(page, 'Signed in')).toHaveCount(0, { timeout: 20_000 })
    await page.mouse.move(640, 790)
    await page.screenshot({ path: join(PLUGIN, 'screenshot.png') })
  } finally {
    await g.stop()
  }
})
