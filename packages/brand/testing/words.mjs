// The plain-words match itself, with no file access, so a browser can run it
// too (the showroom's Quality page checks a sentence as you type it). The
// list is ../copy/plain-words.json; plain-words.mjs reads it for Node.

/**
 * The entries that bind a product: the suite's, the raw identifiers, the
 * product's own section of the list (its token id), and any `extra` it
 * passes, each `{ term, match, instead?, exact? }`.
 */
export function plainWordsFor(list, { product, extra = [] } = {}) {
  return [...list.suite, ...list.identifiers, ...((product && list.products[product]) ?? []), ...extra];
}

/** Every entry the text holds, with what it matched and what to say instead. */
export function findPlainWords(text, entries) {
  const found = [];
  for (const entry of entries) {
    for (const hit of text.matchAll(new RegExp(entry.match, entry.exact ? 'g' : 'gi'))) found.push({ term: entry.term, text: hit[0], instead: entry.instead ?? null });
  }
  return found;
}
