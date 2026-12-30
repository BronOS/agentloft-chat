// What is wrong with the sign-in, in words for the person: what it is and what to do. The settings page shows them, and
// Inbox the title. They name no address, no account and nothing Google wrote.

/** Pages of Google's the person needs. The settings page opens them in the browser. */
export const PAGES = {
  audience: { label: 'Open Audience', url: 'https://console.cloud.google.com/auth/audience' },
  clients: { label: 'Open Clients', url: 'https://console.cloud.google.com/auth/clients' },
  chatApi: { label: 'Open the Google Chat API', url: 'https://console.cloud.google.com/apis/library/chat.googleapis.com' },
  peopleApi: { label: 'Open the People API', url: 'https://console.cloud.google.com/apis/library/people.googleapis.com' },
  chatApp: { label: 'Open the configuration', url: 'https://console.cloud.google.com/apis/api/chat.googleapis.com/hangouts-chat' },
}

/** What the four boxes on Google's page say, by their scopes: https://developers.google.com/identity/protocols/oauth2/scopes. */
const BOXES = {
  spaces: '“View chat and spaces in Google Chat”',
  messages: '“View messages and reactions in Google Chat”',
  readstate: '“View and modify last read time for Google Chat conversations”',
  directory: '“See and download your organization’s Google Workspace directory”',
}

/**
 * `do`: what helps. `again`: a look at Google may find it fixed, so the page has Check again. `signIn`: it takes a new sign-in, and the
 * page has Sign in, also when an earlier one is there. `later`: neither. A text names no other button of ours (test/states.test.mjs).
 * @type {Record<string, { title: string, text: string, tone: 'warn' | 'error', do: 'again' | 'signIn' | 'later', page?: keyof typeof PAGES }>}
 */
const WORDS = {
  noClient: {
    tone: 'warn',
    do: 'signIn',
    title: 'The client ID or the client secret is missing',
    text: 'Both come from your own Google app. Save them in Google Chat’s settings, then sign in. The steps to make the app are there too, and one made for Gmail can be used again.',
  },
  badId: {
    tone: 'error',
    do: 'signIn',
    title: 'That is not a client ID',
    text: 'A client ID ends in .apps.googleusercontent.com. Copy it again from your client’s page at Google.',
    page: 'clients',
  },
  // Google's `invalid_client`: "The OAuth client secret is incorrect", and `deleted_client`. A client nobody used for six
  // months is deleted, and a secret is shown only when it is made:
  // https://developers.google.com/identity/protocols/oauth2/web-server#authorization-errors
  // https://support.google.com/cloud/answer/15549257
  wrongClient: {
    tone: 'error',
    do: 'signIn',
    title: 'Google does not accept your client ID and client secret',
    text: 'Copy both again from the same client, save them, and sign in. Google shows a secret only when it is made: if you no longer have it, press Add secret on the client’s page. If the client is gone, make a new one.',
    page: 'clients',
  },
  otherClient: {
    tone: 'warn',
    do: 'signIn',
    title: 'You changed the client ID',
    text: 'Google Chat still uses the sign-in of the earlier one. Sign in again to use the new one.',
  },
  // Why a refresh token stops: https://developers.google.com/identity/protocols/oauth2#expiration
  ended: {
    tone: 'warn',
    do: 'signIn',
    title: 'Google ended the sign-in',
    text: 'Sign in again: your settings are kept. If it happens every 7 days, your Google app is still in “Testing”: make its audience Internal, or set it to “In production”. Google also ends it when you change your password or take the access away.',
    page: 'audience',
  },
  lost: { tone: 'warn', do: 'signIn', title: 'The sign-in is gone', text: 'It is no longer kept on this computer. Sign in again.' },
  // No on Google's page, or `admin_policy_enforced` where the sign-in is exchanged for a token.
  denied: {
    tone: 'warn',
    do: 'signIn',
    title: 'The sign-in was refused at Google',
    text: 'Nothing was changed. To use Google Chat, sign in again and allow it there. The administrator of your organisation may have to allow your app first.',
  },
  // An app that asks for more than one thing has a box for each on Google's page, and any may be left out:
  // https://developers.google.com/identity/protocols/oauth2/resources/granular-permissions
  noAccess: {
    tone: 'warn',
    do: 'signIn',
    title: 'A box was left unticked at Google',
    text: '{boxes}. Without it agentloft cannot show your chats. Sign in again, and leave every box on Google’s page ticked. If there is no such box, add all four scopes to your app first: step 5 below.',
  },
  noDirectory: {
    tone: 'warn',
    do: 'signIn',
    title: 'Some people may have no name here',
    text: '{boxes}. Everything else works. To see every name, sign in again and leave every box ticked.',
  },
  // Google writes only that its guides need "a Business or Enterprise Google Workspace account".
  personal: {
    tone: 'error',
    do: 'signIn',
    title: 'This is a personal Google account',
    text: 'Google lets a program read Google Chat only with a Google Workspace account, from work or school. Sign in again and pick that one.',
  },
  apiOff: {
    tone: 'error',
    do: 'again',
    title: 'The Google Chat API is off in your Google app',
    text: 'Turn it on for the app’s project, wait a few minutes, then press Check again.',
    page: 'chatApi',
  },
  peopleOff: {
    tone: 'warn',
    do: 'again',
    title: 'The People API is off in your Google app',
    text: 'agentloft asks it for the names of people. Turn it on for the app’s project, wait a few minutes, then press Check again. Chats work without it, but some people may have no name.',
    page: 'peopleApi',
  },
  // Which messages are the person's own is asked of a message of theirs, or else of the People API.
  nobody: {
    tone: 'error',
    do: 'again',
    title: 'agentloft cannot tell which messages are yours',
    text: 'Google’s People API says it. Turn it on for your app’s project, wait a few minutes, then press Check again.',
    page: 'peopleApi',
  },
  // "To perform create, update, and delete API calls … you must enable the Chat API and configure a Chat app":
  // https://developers.google.com/workspace/chat/configure-chat-api
  noApp: {
    tone: 'warn',
    do: 'later',
    title: 'Google takes no read marks from your app yet',
    text: 'Your chats are read, but Mark read does not reach Google. Your app needs its “Chat app configuration”: fill in a name, an avatar address and a description, and save it. Step 3 below has what to write. This goes away with the next mark that Google takes.',
    page: 'chatApp',
  },
  // `admin_policy_enforced` when a sign-in is renewed: https://developers.google.com/identity/protocols/oauth2#expiration
  refused: {
    tone: 'error',
    do: 'again',
    title: 'Google refuses access to your chats',
    text: 'The administrator of your organisation may have to turn Google Chat on for you, or to allow your app.',
  },
  timeout: {
    tone: 'warn',
    do: 'signIn',
    title: 'The sign-in was not finished',
    text: 'agentloft waited 5 minutes for Google’s page. Sign in again. If Google shows an error there, check the client ID, that the client’s type is “Desktop app”, and that you picked your work or school account.',
  },
  elsewhere: {
    tone: 'warn',
    do: 'signIn',
    title: 'Sign in on the computer agentloft runs on',
    text: 'Google sends you back to that computer, so the sign-in has to start in a window there.',
  },
  busy: { tone: 'warn', do: 'signIn', title: 'Another sign-in is still open', text: 'Finish it in your browser, or press Sign in again.' },
  // agentloft opens at most three pages in 10 s for a plugin.
  limited: { tone: 'warn', do: 'signIn', title: 'Too many tries at once', text: 'Wait ten seconds, then press Sign in again.' },
  noClick: { tone: 'warn', do: 'signIn', title: 'Google’s page was not opened', text: 'Press Sign in again.' },
  locked: {
    tone: 'error',
    do: 'again',
    title: 'agentloft’s secret store is locked',
    text: 'The sign-in is kept there, and cannot be read or saved until it opens again. Settings › Plugins says why.',
  },
  leaving: {
    tone: 'error',
    do: 'again',
    title: 'The sign-out is not finished',
    text: 'Google Chat is no longer read, but the sign-in is still in agentloft’s secret store, which is locked. Press Check again once it opens. Settings › Plugins says why it is locked.',
  },
  failed: { tone: 'error', do: 'signIn', title: 'Google did not finish the sign-in', text: 'Check your connection, wait a minute, and sign in again.' },
  network: { tone: 'warn', do: 'again', title: 'Google Chat cannot be reached', text: 'Check your connection, then press Check again. You are still signed in.' },
  wait: {
    tone: 'warn',
    do: 'again',
    title: 'Google Chat asks to wait',
    text: 'It has a problem, or was asked too often. You need not do anything: agentloft looks again by itself, and you are still signed in.',
  },
  odd: {
    tone: 'warn',
    do: 'again',
    title: 'agentloft cannot use Google Chat’s answer',
    text: 'Press Check again in a few minutes. You are still signed in.',
  },
}
export const WHYS = Object.keys(WORDS)

const list = (words) => (words.length < 2 ? words.join('') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)

/**
 * The words for a reason; null for none. `lacks`: the scopes not given, by their names in account.js.
 * @param {string | null | undefined} why @param {{ lacks?: string[] }} [o]
 * @returns {{ why: string, title: string, text: string, tone: string, again: boolean, signIn: boolean, page?: { label: string, url: string } } | null}
 */
export function say(why, { lacks = [] } = {}) {
  if (!why) return null
  const { page, do: helps, text, ...words } = WORDS[why] ?? WORDS.failed
  const named = lacks.map((l) => BOXES[l]).filter(Boolean)
  const boxes = named.length ? `Not ticked: ${list(named)}` : 'It is one of the four on Google’s page'
  return { why, ...words, text: text.replace('{boxes}', () => boxes), again: helps === 'again', signIn: helps === 'signIn', ...(page ? { page: PAGES[page] } : {}) }
}
