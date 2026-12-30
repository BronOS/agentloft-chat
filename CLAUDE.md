# Google Chat, a plugin for agentloft

A source for Inbox (`bronos.chat`): it signs in at Google with the person's own Google app (Google Workspace only), gives their chats as a
feed, and draws one conversation, with agentloft's notes on it. It does not sort, hide or rank, sends nothing, and writes nothing at Google
but read times. It is a sibling of `../agentloft-gmail` and shares its shapes, not its code: each repository stands alone. It is installed
like anyone's plugin and has only what the public API gives.

In the agentloft checkout (`../agentloft`): `docs/plugins/guide.md` is the plugin API, `docs/plugins/inbox-feed.md` the contract of a source,
`docs/design/022-inbox/design.md` the design of the family.

## Layout

- `plugin.json`: the manifest. `backend/main.ts` puts the parts together.
- `backend/google.js`: Google's addresses and the one `fetch`; tests put another file in its place. `http.js` is the only way to Google's
  APIs, `account.js` the sign-in, `words.js` what a person is told when something is wrong, and what to do.
- `source.js` looks and answers, `poll.js` and `limit.js` say when it looks, `feed.js` numbers the list and tells what changed (it knows
  nothing of Chat), `keep.js` keeps the list.
- `model.js` says what a conversation is and what is unread in it, by Google's two kinds of read time. `marking.js` says what of a mark Google
  can be told and what is kept here, `readstate.js` brings marks there one after another. `stamp.js` compares Google's times to the last digit.
- `chats.js` has what is open, `document.js` one conversation as its page and an agent get it. `format.js` and `cards.js` make a message a
  tree, `views/chat/draw.js` builds it, `saying.js` makes it text. `pictures.js` fetches the pictures put into Google Chat.
- `views/settings/` is the Account card in Settings with the steps for the Google app, `views/chat/` one conversation.
- `testkit/agentloft.mjs` and `testkit/inbox.mjs`: the one place that finds each of those checkouts. `testkit/google/`: Google for the tests:
  the sign-in and token server, the file that takes the place of `backend/google.js`, `chat.js`, which answers as Google's reference says,
  its refusals too, and `google.json`, the made-up chats.
- `e2e/agentloft.ts`: what the specs take from the checkout. `e2e/google.ts` links a copy of the plugin, with Google's stand-in in it, in a
  test daemon; `e2e/inbox.ts` a copy of the real Inbox beside it.

## Commands

- `node scripts/test.mjs` runs `node`, `deno`, `lint` and `types`; name one to run it alone. Deno is the checkout's pinned one, never one from PATH.
- `node scripts/test.mjs e2e [--project=chromium] [e2e/chat.spec.ts] …`: the specs, against the daemon built in the checkout (`README.md` says
  how). From an agentloft tab: `env -u AGENTLOFT_TOKEN`. No trace in WebKit: on a Mac its pictures crash the login session.
- `e2e/install.spec.ts` installs the last commit, so commit before it says anything of a change.
- `types` reads agentloft's types at `../agentloft`, whatever `AGENTLOFT` says.
- `node scripts/test.mjs e2e -c e2e/pictures` writes `screenshot.png`; `<agentloft>/scripts/render-plugin-cards scripts/card.svg card.png` the card.

## Rules

- `http.js` calls only the addresses it lists, exactly as it writes them: GET, and one PATCH for each of the two read times, with only
  `lastReadTime` (`test/http.test.mjs`).
- A view belongs to the account it was opened with: its key has both (`keyOf` in `chats.js`), so an old tab never shows, sends or marks for
  the next account (`test/chats.test.mjs`).
- Mark read in a view goes up to what its page said the person had before them (`saw`), not to what the backend has: not past a
  "new message" line (`e2e/chat.spec.ts`).
  From Inbox's list it goes up to what the list has now: the contract's `setRead` has only ids.
- What Google refuses, or whose sign-in ended, is neither shown nor sent. A conversation that only fell out of the list is read by its id as
  before, but not marked (`test/chats.test.mjs`).
- What the storage cannot give stays named and is not written over: it may have marks that nobody else has (`test/keep.test.mjs`).
- A look reads a space back to the first day it has not read, ten pages at most and 200 more pages a look. `from` of a space says since when all is known,
  and no mark moves the space's read time over what is not.
- A mark never reaches further than the person saw and never changes another conversation; one that Google cannot take so is kept here, says
  so in the opened conversation, and ends with the next message (`test/source.test.mjs`, random rounds against a model of Google).
- No message's text is ever HTML in a page: it reaches it as a tree with listed elements, and links only to http, https and mailto, whatever its
  writer does (`test/format.test.mjs`, `test/draw.test.mjs`).
- Nothing is asked of the web for a message: its own pictures come from Google's API with the person's sign-in, those of cards and GIFs are left
  out (`e2e/chat.spec.ts`).
- Open in Google Chat uses only the address that Google gives for the space, and only on Google Chat's own sites (`test/chats.test.mjs`).
- No token, secret, address or message is in a log, an error or a file but the plugin's own storage, which has the list with the first
  words of each newest message (`e2e/settings.spec.ts`).
- No test reaches Google or uses a real account, and every message in them is made up. No private data in this repository.
- No link out of this folder may be in it (`node_modules` included): agentloft then refuses to link it.
