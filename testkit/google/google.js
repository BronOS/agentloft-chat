// Google's stand-in, put in the place of the plugin's `backend/google.js` in a test's own copy of it (e2e/google.ts): the same
// exports, and nothing here reaches the network. The API is chat.js, with the chats of `google.json` beside this file. That is read at
// each request, so a test changes it while the plugin runs. The sign-in's addresses are Google's own names over http, which only a test
// daemon connects, to server.ts (`netNames`).

import { Chat, no } from './chat.js'

export const CHAT = 'https://chat.googleapis.com'
export const PEOPLE = 'https://people.googleapis.com'
export const AUTH_URL = 'http://accounts.google.com/o/oauth2/v2/auth'
export const TOKEN_URL = 'http://oauth2.googleapis.com/token'

const chat = new Chat()
const START = Date.now()
/** The spaces as the file had them last: one that is the same there keeps the marks it got here. */
let filed = new Map()

function file({ me, people = {}, now = START, files = {}, noApp = false, spaces }) {
  Object.assign(chat, { me, people, files, noApp, now: () => now })
  const next = new Map(spaces.map((s) => [s.id, JSON.stringify(s)]))
  for (const s of spaces) if (filed.get(s.id) !== next.get(s.id)) chat.space(s)
  for (const id of filed.keys()) if (!next.has(id)) chat.leave(id)
  filed = next
}

/**
 * `google.json`: { me, people, now? (ms: what every `ago` counts from, else when this started), spaces (as `Chat.space` takes them), files?, noApp?,
 * refuse?: true (401, as for a token that was taken away), fail?: { api?: 'people', status, reason?, message?, retryAfter? } }.
 */
export async function send(url, init) {
  const now = JSON.parse(await Deno.readTextFile(new URL('./google.json', import.meta.url)))
  if (!/^Bearer AT-\d+$/.test(init.headers.authorization) || now.refuse) return no(401, '')
  const { fail } = now
  if (fail && (fail.api === 'people') === url.startsWith(PEOPLE)) return no(fail.status, fail.reason, fail.message, fail.retryAfter ? { 'retry-after': fail.retryAfter } : {})
  file(now)
  return chat.answer(url, init)
}
