# Google Chat for agentloft

A plugin for [agentloft](https://github.com/BronOS/agentloft): it gives the unread messages of one Google Chat account to Inbox, and shows
the conversation when you open one there. It marks conversations read or unread. It cannot write, change or delete a message.

![A thread in a tab, beside Inbox](screenshot.png)

Messages are fetched from Google by the plugin on your computer and go nowhere else, unless you send them to an agent yourself, or let
Secretary read them (a setting, on from the start). The sign-in is kept sealed by agentloft.

It needs agentloft 0.6.0 or newer, and Inbox to list the messages. It is installed as any plugin: Settings › Plugins, from a git tag, or
from a folder for working on it.

**Only Google Workspace accounts work**, from work or school. Google has no way into Chat for a program with a personal Gmail account.

## What you see

- Each direct message, group chat and space is one item. A space whose messages have threads gives one item for each thread.
- Unread ones are listed for 30 days, read ones for as long as "How far back" says.
- A conversation you open shows its newest message first in view: who wrote what and when, links, formatting, what was edited or deleted.
  Pictures that were put into Google Chat are shown. Other files are listed by name: open the conversation in Google Chat for them.
- Of a space with thousands of messages a month only the newest 2,000 are looked at, and of all conversations the newest 1,000 are listed, of
  one space the newest 150 threads. Inbox says so then. One that you have open goes on when it leaves the list, but cannot be marked.
- Reactions, and pictures that an app or a GIF takes from the web, are not shown.

## Marks

Mark read and Mark unread also change Google Chat. There is one exception. Google keeps one time for a whole space, "read up to here", and
a time for the answers in each thread. So a thread cannot be marked there when other unread threads would be marked with it. Then
the plugin keeps the mark itself: Inbox shows it as read, Google Chat still shows it as unread, and the opened conversation says so. A
newer message always makes it unread again.

## Setting it up

Google lets a program read your chats only through an app that is registered there, so you make one of your own, once. It takes about
fifteen minutes. Settings › Plugins › Google Chat has the same steps, with a link to each of Google's pages:

1. Make a project in the Google Cloud console, with your work account. Any name will do. Under Organization choose your company.
2. Turn on two APIs in that project: the Google Chat API and the People API. The second one gives the names of people.
3. Fill in the Chat app configuration, on the page Configuration of the Google Chat API: a name, the address of a picture, a description, and
   "Enable Interactive features" off. Google takes no read mark before that.
4. Register the app: a name without "Google" in it, your email address, and Internal as the audience.
5. Say what it may ask for: on the page Data access, add the four scopes that the settings page lists.
6. Make a client of the type Desktop app. Copy its client ID and its client secret into Settings › Plugins › Google Chat and save each.
   Google shows the secret only once.
7. Press Sign in there, and leave every box on Google's page ticked.

If you made a Desktop app client before, for Gmail in agentloft or for cc-cockpit, you can use it again: save its ID and secret. One from
cc-cockpit's Google Chat has the rest already. For one made for Gmail, do steps 2, 3 and 5 in its project first.

Your company may not let you make a project, or may block apps it does not know. Then ask who runs your Google Workspace.

The four scopes let it read the list of your chats, read their messages, read and move your read marks, and read the names in your company's
directory. To take the access back, press Sign out in the same place, or remove the app in your Google account.

## Tests

They need a checkout of agentloft with its tools (`pnpm install`, `scripts/fetch-deno`). It is looked for at `../agentloft`; `AGENTLOFT`
names another folder.

```sh
node scripts/test.mjs                 # node, deno, lint and types
node scripts/test.mjs e2e             # in Chromium and WebKit, against a test daemon of that checkout
```

For the last one build the daemon there first: `pnpm -C client build`, then
`cargo build -p agentloft-daemon -p aloft -p stand-in-agent`. One spec also needs a checkout of Inbox, at `../agentloft-inbox` or where
`AGENTLOFT_INBOX` says. No test reaches Google or uses a real account.

## Licence

MIT, see [LICENSE](LICENSE).
