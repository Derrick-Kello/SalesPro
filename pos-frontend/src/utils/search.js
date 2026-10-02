// Forgiving search used by every search box in the app.
//
// A row matches when each word the user typed appears somewhere in its
// fields, in any order and anywhere inside a word. Case, accents and
// punctuation are ignored, and spaces inside the field don't count either:
//   "red shirt"  finds "Shirt - Red (XL)"
//   "tshirt"     finds "T-Shirt"
//   "hirt"       finds "Shirt"

/** Lowercase, strip accents, and turn punctuation into spaces. */
export function normalizeSearchText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()
}

/** The words of a search query, ready for `matchesSearch`. */
export function searchTokens(query) {
  const text = normalizeSearchText(query)
  return text ? text.split(' ') : []
}

/**
 * True when every word of `query` appears in at least one of `fields`.
 * Fields may be strings, numbers, nullish, or arrays of those (e.g. tag names).
 * An empty query matches everything.
 */
export function matchesSearch(query, ...fields) {
  const tokens = Array.isArray(query) ? query : searchTokens(query)
  if (tokens.length === 0) return true
  const hay = normalizeSearchText(fields.flat(Infinity).filter((f) => f != null).join(' '))
  const compact = hay.replace(/ /g, '')
  return tokens.every((t) => hay.includes(t) || compact.includes(t))
}
