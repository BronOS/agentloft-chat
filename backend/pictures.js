// The pictures people put into Google Chat, as bytes the page may show. They come from Google with the person's own sign-in, so nobody
// learns that one was looked at. What comes is a picture by its own bytes, never by what it is called: PNG, JPEG, GIF or WebP, and not
// one that is small to send and huge to draw. SVG is a document that can hold programs and addresses, so it is none.

import { lanes } from './limit.js'

/** For one conversation at a time. `all` counts what was sent, picture or not; those on their way when it is reached still come. */
export const LIMIT = { count: 40, each: 10 * 1024 * 1024, all: 60 * 1024 * 1024, eachMs: 20_000, allMs: 90_000, atOnce: 3 }
const MAX_SIDE = 12_000
const MAX_POINTS = 40_000_000

/** `{ type, width, height }` of a picture this plugin shows, by its bytes; null for anything else. */
export function pictureOf(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < 16) return null
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const text = (at, n) => String.fromCharCode(...bytes.subarray(at, at + n))
  let found = null
  try {
    if (v.getUint32(0) === 0x89504e47 && v.getUint32(4) === 0x0d0a1a0a && text(12, 4) === 'IHDR') found = ['png', v.getUint32(16), v.getUint32(20)]
    else if (/^GIF8[79]a$/.test(text(0, 6))) found = ['gif', v.getUint16(6, true), v.getUint16(8, true)]
    else if (v.getUint16(0) === 0xffd8) found = ['jpeg', ...jpegSize(v)]
    else if (text(0, 4) === 'RIFF' && text(8, 4) === 'WEBP') found = ['webp', ...webpSize(v, text(12, 4))]
  } catch {
    // Cut off before its size.
  }
  if (!found) return null
  const [kind, width, height] = found
  if (!(width > 0 && height > 0 && width <= MAX_SIDE && height <= MAX_SIDE && width * height <= MAX_POINTS)) return null
  return { type: `image/${kind}`, width, height }
}

/** The size in the first frame header: https://www.w3.org/Graphics/JPEG/itu-t81.pdf, B.2.2 */
function jpegSize(v) {
  for (let at = 2; ; ) {
    while (v.getUint8(at) === 0xff && v.getUint8(at + 1) === 0xff) at++
    if (v.getUint8(at) !== 0xff) return []
    const kind = v.getUint8(at + 1)
    if (kind >= 0xc0 && kind <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(kind)) return [v.getUint16(at + 7), v.getUint16(at + 5)]
    if (kind === 0xda || kind === 0xd9) return []
    at += 2 + v.getUint16(at + 2)
  }
}

/** https://developers.google.com/speed/webp/docs/riff_container */
function webpSize(v, chunk) {
  if (chunk === 'VP8X') return [1 + (v.getUint32(24, true) & 0xffffff), 1 + ((v.getUint32(26, true) >>> 8) & 0xffffff)]
  if (chunk === 'VP8 ') return [v.getUint16(26, true) & 0x3fff, v.getUint16(28, true) & 0x3fff]
  if (chunk !== 'VP8L') return []
  const bits = v.getUint32(21, true)
  return [(bits & 0x3fff) + 1, ((bits >>> 14) & 0x3fff) + 1]
}

/**
 * Loads pictures, and tells of each as it comes.
 * @param {{ id: string, file: string }[]} wanted `file`: Google's name of its bytes
 * @param {{
 *   ask: (file: string, o: object) => Promise<Uint8Array>, put: (bytes: Uint8Array, type: string) => Promise<any>,
 *   got: (id: string, picture: { ref: any, width: number, height: number }) => void, signal: AbortSignal, limit?: typeof LIMIT,
 * }} o
 * @returns {Promise<{ failed: string[], rest: string[] }>} the ids that did not come, and those not asked for: these were enough at a time
 */
export async function loadPictures(wanted, { ask, put, got, signal, limit = LIMIT }) {
  const lane = lanes(limit.atOnce)
  const end = AbortSignal.any([signal, AbortSignal.timeout(limit.allMs)])
  const failed = []
  const rest = wanted.slice(limit.count).map((w) => w.id)
  let left = limit.all
  let stop = false
  const one = async (w) => {
    if (stop || end.aborted) return void failed.push(w.id)
    if (left <= 0) return void rest.push(w.id)
    try {
      const bytes = await ask(w.file, { signal: end, timeoutMs: limit.eachMs, maxBytes: limit.each })
      left -= bytes.length
      const picture = pictureOf(bytes)
      if (!picture) return void failed.push(w.id)
      const ref = await put(bytes, picture.type)
      if (!signal.aborted) got(w.id, { ref, width: picture.width, height: picture.height })
    } catch (e) {
      failed.push(w.id)
      if (e?.kind === 'bad') left -= limit.each
      // Google's limit: the others would be refused too.
      if (e?.kind === 'busy') stop = true
    }
  }
  await Promise.all(wanted.slice(0, limit.count).map((w) => lane(() => one(w))))
  return { failed, rest }
}
