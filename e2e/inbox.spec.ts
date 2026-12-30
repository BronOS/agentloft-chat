// The person's chats in the real Inbox (testkit/inbox.mjs), from the first sign-in to one that ran out. All of them are made up.

import { approveBundled, AxeBuilder, expect, freshProject, signInTrusted, test } from './agentloft.ts'
import { CHAT, CLIENT, googleDaemon } from './google.ts'
import { badge, chat, inbox, linkInbox, over, row, shots, toast } from './inbox.ts'
import { allow } from './settings.ts'

test.use({ viewport: { width: 1280, height: 860 } })
test.describe.configure({ timeout: 180_000 })

test('in Inbox: a failed sign-in, then the rows, an opened one, Mark read and Undo, a kept mark, and a sign-in that ran out', async ({ context, page }) => {
  const g = await googleDaemon({ also: ['agentloft.claude', 'agentloft.codex'] })
  try {
    const client = await g.daemon.trusted()
    // Renewed at each call, so that the end of the sign-in is seen at the next.
    g.google.expiresIn = 30
    await g.browse(context)
    const { project } = await freshProject(g.daemon, client, 'shop', 1)
    await approveBundled(g.daemon, [project])
    await signInTrusted(context, page, g.daemon)
    await page.goto(`${g.daemon.url}/p/${project}`)
    await linkInbox(g, project, page)
    await g.link(project)
    await expect(inbox(page).getByText('Set it up in Settings › Plugins › Google Chat.')).toBeVisible({ timeout: 30_000 })
    for (const [key, value] of [['clientId', CLIENT.id], ['clientSecret', CLIENT.secret], ['minutes', 1]] as const) {
      await client.call('plugin.settings.set', { plugin: CHAT, key, value })
    }
    const signIn = inbox(page).getByRole('button', { name: 'Sign in to Google Chat', exact: true })
    await expect(signIn).toBeVisible({ timeout: 30_000 })

    // No at Google: Inbox says why, and has the button still.
    let opened = context.waitForEvent('page')
    await signIn.click()
    let popup = await opened
    await popup.getByRole('link', { name: 'Cancel' }).click()
    await expect(inbox(page).getByText('The sign-in was refused at Google').first()).toBeVisible()
    await shots(page, '1-refused')
    await popup.close()
    // Inbox takes the next press once its own wait for the browser is over.
    await expect(signIn).toBeEnabled({ timeout: 70_000 })
    opened = context.waitForEvent('page')
    await signIn.click()
    popup = await opened
    await allow(popup)

    await expect(row(page, 'Dana Wells')).toBeVisible({ timeout: 30_000 })
    await expect(toast(page, 'Signed in to Google Chat')).toBeVisible()
    await expect(badge(page)).toHaveText('4')
    await expect(row(page, 'Dana Wells')).toContainText('Direct message')
    await expect(row(page, 'staging is down again')).toContainText('staging is back, it was the certificate again')
    await shots(page, '2-list')
    const { violations } = await new AxeBuilder({ page }).include('.vframe').analyze()
    expect(violations).toEqual([])

    await row(page, 'Dana Wells').locator('.open').click()
    await expect(over(page)).toBeVisible()
    await expect(chat(page).getByRole('heading', { level: 1 })).toHaveText('Dana Wells')
    await expect(chat(page).getByRole('article').last()).toBeInViewport()
    await expect(chat(page).getByRole('img')).toHaveJSProperty('naturalWidth', 960)
    await shots(page, '3-open')
    // From its header: done with, here and there.
    await over(page).getByRole('button', { name: 'Mark read', exact: true }).click()
    await expect(over(page)).toHaveCount(0)
    await expect(row(page, 'Dana Wells')).toHaveCount(0)
    await expect(badge(page)).toHaveText('3')

    // From the row, and back.
    const build = row(page, 'Build 812 failed')
    await build.hover()
    await build.getByRole('button', { name: /^Mark read/ }).click()
    await expect(toast(page, 'Marked read, in Google Chat too')).toBeVisible()
    await expect(build).toHaveCount(0)
    await toast(page, 'Marked read, in Google Chat too').getByRole('button', { name: 'Undo' }).click()
    await expect(build).toBeVisible()
    await expect(badge(page)).toHaveText('3')

    // Read ones are under Read, and one is marked unread from there.
    await inbox(page).locator('.al-seg').getByText('Read', { exact: true }).click()
    const dana = row(page, 'Dana Wells')
    await expect(dana).toBeVisible()
    await dana.hover()
    await dana.getByRole('button', { name: /^Mark unread/ }).click()
    await expect(dana).toHaveCount(0)
    await inbox(page).locator('.al-seg').getByText('Unread', { exact: true }).click()
    await expect(dana).toBeVisible()

    // The sign-in ends at Google: the list stays, and the way back is one press.
    g.google.end()
    const pull = row(page, 'could you look at my pull request')
    await pull.hover()
    // Inbox takes two presses at once for a double click.
    await page.waitForTimeout(400)
    await pull.getByRole('button', { name: /^Mark read/ }).click()
    await expect(inbox(page).getByText('Google Chat is signed out')).toBeVisible()
    await expect(pull).toBeVisible()
    await expect(inbox(page).getByText('Google ended the sign-in').first()).toBeVisible()
    await expect(dana).toBeVisible()
    await shots(page, '4-ran-out')
    opened = context.waitForEvent('page')
    await inbox(page).getByRole('button', { name: 'Sign in', exact: true }).click()
    await allow(await opened)
    await expect(inbox(page).getByText('Google Chat is signed out')).toHaveCount(0)
    await expect(dana).toBeVisible()
  } finally {
    await g.stop()
  }
})
