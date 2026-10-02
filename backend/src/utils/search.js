// Word-by-word search for Prisma queries, matching the POS frontend's search
// (pos-frontend/src/utils/search.js). Each word the user typed must appear in
// at least one of the fields, in any order: "red shirt" finds "Shirt - Red".

function searchTokens(search) {
  return String(search ?? "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

/**
 * Prisma conditions for a search box: one `{ OR }` per typed word, to be
 * AND-ed together. `fieldsFor(word)` returns the OR list for a single word.
 * Returns [] for an empty search.
 */
function searchConditions(search, fieldsFor) {
  return searchTokens(search).map((word) => ({ OR: fieldsFor(word) }));
}

const contains = (word) => ({ contains: word, mode: "insensitive" });

module.exports = { searchTokens, searchConditions, contains };
