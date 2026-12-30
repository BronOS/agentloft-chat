// Read and unread: the person's marks on their way to Google, over what Google last said.
//
// - A mark shows at once. It stays until Google has taken it, and then it is what Google says; refused, it is gone, and the item is
//   what Google said last, which may be news since the press.
// - Marks of one conversation go one after another in the order they were made, so the last one wins at Google too, and each of who
//   asked hears about their own.

import { ChatError } from './http.js'

/** Marks that wait: more than a person can press, and an end for a program that does not stop. */
const MAX_WAITING = 500

export class Marks {
  /** By conversation: { left: [{ read }, …], line }: the marks made and not settled, in order, and the last one's turn. */
  #open = new Map()
  #o

  /**
   * @param {{ send: (id: string, read: boolean, upTo?: string, signal?: AbortSignal) => Promise<void>, done: (id: string, read: boolean) => void,
   *   changed: (id: string) => void }} o `send` marks at Google; `done` is told what Google took, before `changed`
   */
  constructor(o) {
    this.#o = o
  }

  /** Whether a mark of one is on its way. */
  has(id) {
    return this.#open.has(id)
  }

  /** What to show of a conversation whose state at Google is `read`. */
  of(id, read) {
    return this.#open.get(id)?.left.at(-1)?.read ?? read
  }

  get full() {
    return [...this.#open.values()].reduce((n, x) => n + x.left.length, 0) >= MAX_WAITING
  }

  /** Marks a conversation, at once here and then at Google. `upTo`: the newest message the person saw, when that is known. Rejects as `send` does. */
  async set(id, read, upTo, signal) {
    const mine = { read }
    const open = this.#open.get(id) ?? { left: [], line: Promise.resolve() }
    this.#open.set(id, open)
    open.left.push(mine)
    this.#o.changed(id)
    const sent = open.line.then(() => {
      if (this.#open.get(id) !== open) throw new ChatError('cancelled', 'The account changed meanwhile.')
      return this.#o.send(id, read, upTo, signal)
    })
    open.line = sent.catch(() => {})
    let ok = false
    try {
      await sent
      ok = true
    } finally {
      // Gone together with its account otherwise: nothing here is about it any more.
      if (this.#open.get(id) === open) {
        open.left.splice(open.left.indexOf(mine), 1)
        if (!open.left.length) this.#open.delete(id)
        if (ok) this.#o.done(id, read)
        this.#o.changed(id)
      }
    }
  }

  /** Another account: what still waits is never sent. */
  clear() {
    this.#open.clear()
  }
}
