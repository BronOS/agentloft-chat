// The last list on this computer, so that it is there at once after a restart: what the items show, and nothing more. It is kept in
// parts, since one value holds 1 MiB at most.
//
// A change writes new parts first, then the head that names them, then takes the old parts away. So a stop anywhere between leaves
// a whole list, the old or the new one, and at most parts that no head names, which the next start takes away. The head also
// says whose list it is, by a mark that only the sign-in in the secret store has too: a list of anybody else is never shown.
//
// What cannot be read may be there all the same, with marks that nobody else has: it stays named and is not written over, and is tried
// again before each writing (`rest`).

const HEAD = 'list'
const PART = 'part/'
const PARTS = 16
/** Of one part, as it is written: a value holds 1 MiB. One space at its largest is well under it (model.js, poll.js). */
const MAX_BYTES = 900_000
const AGAIN_MS = 5_000
/** Of a value that could not be read. */
const FAILED = { value: Symbol('failed') }
const AGAIN_MAX_MS = 300_000

/** Which part an entry is in: always the same one, so that a change writes few. */
function partOf(id) {
  let h = 0
  for (let i = 0; i < id.length; i++) h = (Math.imul(h, 31) + id.charCodeAt(i)) >>> 0
  return h % PARTS
}
const bytes = new TextEncoder()
const sizeOf = (entry) => bytes.encode(JSON.stringify(entry)).length + 1

/** The entries by part: the same ones together each time, `3.0`, and what does not fit in there in the next, `3.1`. */
function partsOf(entries) {
  const out = new Map()
  const now = Array.from({ length: PARTS }, () => ({ n: -1, room: 0 }))
  for (const e of entries) {
    const [k, size] = [partOf(e.id), sizeOf(e)]
    if (size > now[k].room) now[k] = { n: now[k].n + 1, room: MAX_BYTES }
    now[k].room -= size
    const name = `${k}.${now[k].n}`
    if (!out.has(name)) out.set(name, [])
    out.get(name).push(e)
  }
  return out
}

export class Keep {
  /** What is written: by the part's name, { key, json }. */
  #parts = new Map()
  /** The head is one written or taken up here, not somebody else's. */
  #mine = false
  /** Whose head could not be read: there may be a list. */
  #blind = null
  /** Parts that could not be read yet, and those that were read since: the head names them until what is in them is written anew. */
  #unread = new Set()
  #late = new Set()
  /** Parts of a writing that failed. They go before the next one, so that however many fail, one lot is left. */
  #stray = new Set()
  #warned = false
  #line = Promise.resolve()
  /** Names of parts are never used again, whatever the clock and a restart do. */
  #run = crypto.randomUUID().slice(0, 13)
  #n = 0
  #o

  /** @param {{ store: object, time: import('./limit.js').Time, warn: (what: string) => void }} o `store`: `ctx.storage.app` */
  constructor(o) {
    this.#o = o
  }

  /**
   * The list of `owner`, and nothing of anybody else: what is there otherwise goes.
   * @returns {Promise<{ head: any, entries: any[] } | null>}
   */
  load(owner) {
    return this.#inLine(async () => {
      this.#forget()
      const head = await this.#head(owner)
      if (!head) return null
      const { store } = this.#o
      const read = await Promise.all(
        [...this.#unread].map(async (key) => {
          const entries = (await store.get(key).catch(() => FAILED))?.value
          if (entries === FAILED.value) return []
          this.#unread.delete(key)
          // Broken: Google is asked for those again.
          if (!Array.isArray(entries)) return []
          const n = key.split('/')[1]
          // Two of a name: the second is one that could not be read for a while.
          if (this.#parts.has(n)) this.#late.add(key)
          else this.#parts.set(n, { key, json: JSON.stringify(entries) })
          return entries
        }),
      )
      await this.#sweep().catch(() => {})
      return { head, entries: read.flat() }
    })
  }

  /** The head, when it is `owner`'s; then what it names is `#unread`. */
  async #head(owner) {
    let head
    try {
      head = (await this.#o.store.get(HEAD))?.value
    } catch {
      if (!this.#blind) this.#o.warn('The kept list cannot be read.')
      this.#blind = { owner }
      return null
    }
    this.#blind = null
    if (!owner || head?.owner !== owner || !Array.isArray(head.parts)) {
      // Not waited for: a storage that does not let go of the old list must not hold up the new one.
      void this.drop()
      return null
    }
    this.#mine = true
    for (const key of head.parts) if (typeof key === 'string' && key.startsWith(PART)) this.#unread.add(key)
    return head
  }

  /** The entries that could not be read before and now can be. They are to be in the next `save`. */
  rest() {
    return this.#inLine(async () => {
      if (this.#blind) await this.#head(this.#blind.owner)
      const out = []
      for (const key of this.#unread) {
        const entries = (await this.#o.store.get(key).catch(() => FAILED))?.value
        if (entries === FAILED.value) continue
        this.#unread.delete(key)
        this.#late.add(key)
        if (Array.isArray(entries)) out.push(...entries)
      }
      return out
    })
  }

  /** Keeps a list. `still` is asked before each write: once the account is another, nothing more of it is written. */
  save(head, entries, still) {
    return this.#inLine(async () => {
      const { store } = this.#o
      if (this.#blind) return false
      const parts = partsOf(entries)
      const next = new Map()
      const old = []
      const written = []
      try {
        for (const key of this.#stray) {
          if (!still()) return false
          await store.delete(key)
          this.#stray.delete(key)
        }
        for (const [n, had] of this.#parts) if (!parts.has(n)) old.push(had.key)
        for (const [n, list] of parts) {
          const had = this.#parts.get(n)
          const json = JSON.stringify(list)
          if (had?.json === json) next.set(n, had)
          else {
            if (had) old.push(had.key)
            if (!still()) return false
            const key = `${PART}${n}/${this.#run}-${++this.#n}`
            // Before it is there: a writing that fails may have got through.
            written.push(key)
            await store.set(key, list)
            next.set(n, { key, json })
          }
        }
        if (!still()) return false
        await store.set(HEAD, { ...head, parts: [...[...next.values()].map((p) => p.key), ...this.#unread] })
      } catch {
        for (const key of written) this.#stray.add(key)
        if (!this.#warned) this.#o.warn('The list cannot be kept. It is read again after a restart.')
        this.#warned = true
        return false
      }
      this.#warned = false
      this.#parts = next
      this.#mine = true
      for (const key of [...old, ...this.#late]) await store.delete(key).catch(() => {})
      this.#late.clear()
      return true
    })
  }

  /**
   * Takes all of it away, however often it takes. Between two tries the line is free: a storage that does not let go of the old
   * list holds up no new one, and once that has a head only the old parts are left to take.
   */
  async drop() {
    await this.#inLine(() => this.#forget())
    const { store, time, warn } = this.#o
    for (let failed = 0; ; failed++) {
      try {
        await this.#inLine(async () => {
          // The head first: without it the parts are nobody's.
          if (!this.#mine) await store.delete(HEAD)
          await this.#sweep()
        })
        return
      } catch {
        if (!failed) warn('The kept list cannot be taken away yet.')
        const until = time.steady() + Math.min(AGAIN_MS * 2 ** Math.min(failed, 10), AGAIN_MAX_MS)
        while (time.steady() < until) await new Promise((go) => time.after(until - time.steady(), go))
      }
    }
  }

  #forget() {
    this.#parts.clear()
    this.#unread.clear()
    this.#late.clear()
    this.#mine = false
    this.#blind = null
  }

  /** Takes away the parts no head names. */
  async #sweep() {
    const { store } = this.#o
    const named = new Set([...[...this.#parts.values()].map((p) => p.key), ...this.#unread, ...this.#late])
    let after
    do {
      const { keys, next } = await store.list({ prefix: PART, ...(after ? { after } : {}) })
      for (const { key } of keys) if (!named.has(key)) await store.delete(key)
      after = next
    } while (after)
    this.#stray.clear()
  }

  #inLine(work) {
    const done = this.#line.then(work)
    this.#line = done.catch(() => {})
    return done
  }
}
