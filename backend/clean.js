// Text that strangers wrote, as the feed and the page may have it: without what draws nothing or turns the text around.

/** At most `max` long, with an ellipsis when something is gone. Never half a character. */
export function cut(text, max) {
  if (text.length <= max) return text
  const end = /[\ud800-\udbff]/.test(text[max - 2]) ? max - 2 : max - 1
  return `${text.slice(0, end).trimEnd()}…`
}

/**
 * One line of text at most `max` long. Out goes what draws nothing: control and format characters (direction marks, zero-width
 * spaces), but for the joiners between two letters or emoji.
 */
export function clean(value, max) {
  if (typeof value !== 'string') return ''
  const line = value
    // Before the work on each character: nothing here grows a text.
    .slice(0, max * 8)
    .toWellFormed()
    .replace(/[\s\p{Cc}\u2800\u3164\uffa0]+/gu, ' ')
    .replace(/(?<![^\s\p{Cf}])[\u200c\u200d]|[\u200c\u200d](?![^\s\p{Cf}])/gu, '')
    .replace(/(?![\u200c\u200d])[\p{Cf}\u034f\u115f\u1160\u17b4\u17b5\u180b-\u180f]/gu, '')
    .replace(/ {2,}/g, ' ')
    .trim()
  return cut(line, max)
}

/** The same for a text of many lines: its line ends and spaces stay as they are. */
export function visible(text) {
  return text
    .toWellFormed()
    .replace(/\r\n?|[\u2028\u2029]/g, '\n')
    .replace(/(?![\t\n])\p{Cc}/gu, '')
    .replace(/(?<![^\s\p{Cf}])[\u200c\u200d]|[\u200c\u200d](?![^\s\p{Cf}])/gu, '')
    .replace(/(?![\u200c\u200d])(?![\ufe0e\ufe0f])[\p{Cf}\p{Co}\p{DI}\u2800\ufffc\u{1d159}]/gu, '')
    // Which of two looks a sign has: only right after one.
    .replace(/(?<![\p{N}\p{P}\p{S}])[\ufe0e\ufe0f]/gu, '')
}
