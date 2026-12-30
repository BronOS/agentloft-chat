// The one place that says where agentloft-inbox is: one spec and the pictures show this plugin's chats in it, from a copy. It is
// `../agentloft-inbox`, or the folder AGENTLOFT_INBOX names.

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { PLUGIN } from './agentloft.mjs'

export const INBOX_REPO = resolve(PLUGIN, process.env.AGENTLOFT_INBOX || '../agentloft-inbox')

if (!existsSync(join(INBOX_REPO, 'plugin.json'))) {
  console.error(`No agentloft-inbox at ${INBOX_REPO}. This spec needs it: put it there, or name its folder in AGENTLOFT_INBOX.`)
  process.exit(1)
}
