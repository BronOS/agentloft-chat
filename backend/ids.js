// Google's names of things, and which of them this plugin takes: https://developers.google.com/workspace/chat/api/reference/rest
//
// `spaces/S`, `spaces/S/threads/T`, `spaces/S/messages/M`, `users/U`. A conversation's id here is the name of its space or its thread.

const S = 'spaces/[A-Za-z0-9_-]{1,64}'
const SPACE = new RegExp(`^${S}$`)
const THREAD = new RegExp(`^${S}/threads/[A-Za-z0-9_.-]{1,80}$`)
const MESSAGE = new RegExp(`^${S}/messages/([A-Za-z0-9_.-]{1,100})$`)

const plain = (v) => typeof v === 'string' && !v.includes('..')
export const isSpace = (v) => plain(v) && SPACE.test(v)
export const isThread = (v) => plain(v) && THREAD.test(v)
export const isMessage = (v) => plain(v) && MESSAGE.test(v)
export const isUser = (v) => plain(v) && /^users\/[A-Za-z0-9_-]{1,64}$/.test(v) && v !== ALL
/** The id of an item: a conversation is a whole space or one thread of it. */
export const isId = (v) => isSpace(v) || isThread(v)

/** A mention of everybody in the space. */
export const ALL = 'users/all'
export const spaceOf = (id) => id.split('/').slice(0, 2).join('/')
/** The last part of a message's name, which is what tells two messages of a space apart. */
export const partOf = (message) => MESSAGE.exec(message)?.[1] ?? ''
