// People's names. Google gives a message's sender a name "provided the user is a member of the space or has prior affinity with the
// calling user" (https://developers.google.com/workspace/chat/api/reference/rest/v1/User), and some come without one. So a name is taken
// from wherever one is given, and the People API is asked for the rest: a person's id is the same in both.

import { clean } from './clean.js'
import { isUser } from './ids.js'
import { DAY } from './limit.js'
import { MAX, messageFrom } from './model.js'

const MOST = 2_000
/** Of people.getBatchGet. */
const AT_ONCE = 200

export class Names {
  /** By id, the ones used last at the end: { name, asked }. `asked`: when Google knew none. */
  #all = new Map()
  #now
  #me

  /** @param {() => number} now @param {() => { id: string, name: string }} me the person: their name is known from the sign-in */
  constructor(now, me) {
    this.#now = now
    this.#me = me
  }

  /** '' when nobody knows it. */
  of(id) {
    const me = this.#me()
    if (id !== '' && id === me.id) return me.name || 'you'
    return this.#all.get(id)?.name ?? ''
  }

  #put(id, entry) {
    this.#all.delete(id)
    this.#all.set(id, entry)
    if (this.#all.size > MOST) this.#all.delete(this.#all.keys().next().value)
  }

  /** What messages say themselves. Answers who is in them, without the apps, which nobody else has a name for. */
  learn(raws) {
    const met = new Set()
    for (const m of raws.map(messageFrom).filter(Boolean)) {
      if (m.user && !m.bot) met.add(m.user)
      if (m.user && !m.bot && m.who) this.#put(m.user, { name: m.who })
      for (const [id, name] of m.mentions) {
        if (!isUser(id)) continue
        met.add(id)
        if (name && !this.of(id)) this.#put(id, { name })
      }
    }
    return met
  }

  /** Asks for the names of those who have none yet; once a day for one Google does not know. */
  async look(ids, ask) {
    const now = this.#now()
    const all = [...ids].filter((id) => !this.of(id) && !(now - (this.#all.get(id)?.asked ?? -Infinity) < DAY))
    for (let i = 0; i < all.length; i += AT_ONCE) {
      const users = all.slice(i, i + AT_ONCE)
      const { responses } = await ask('people', { users })
      const found = new Map()
      for (const r of Array.isArray(responses) ? responses : []) {
        const names = Array.isArray(r?.person?.names) ? r.person.names : []
        const name = clean((names.find((n) => n?.metadata?.primary) ?? names[0])?.displayName, MAX.name)
        if (name) found.set(String(r.requestedResourceName ?? r.person.resourceName).replace(/^people\//, 'users/'), name)
      }
      for (const id of users) this.#put(id, found.has(id) ? { name: found.get(id) } : { name: '', asked: now })
    }
  }

  /** Of these people, to be kept. */
  kept(ids) {
    return [...ids].filter((id) => this.of(id)).map((id) => [id, this.of(id)])
  }

  take(pairs) {
    for (const p of Array.isArray(pairs) ? pairs : []) if (isUser(p?.[0]) && typeof p[1] === 'string') this.#put(p[0], { name: clean(p[1], MAX.name) })
  }

  clear() {
    this.#all.clear()
  }
}
