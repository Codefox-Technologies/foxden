// G4, plain words: no entry from copy/plain-words.json and no raw identifier
// on a member-facing screen. The list is data, so the kit, the grep and a
// product's own words read one source.
import { readFileSync } from 'node:fs';
import { named, settle, visit } from './gate.mjs';
import { findPlainWords, plainWordsFor as entriesFor } from './words.mjs';

export const PLAIN_WORDS = JSON.parse(readFileSync(new URL('../copy/plain-words.json', import.meta.url), 'utf8'));

/** The entries that bind a product: see words.mjs. */
export const plainWordsFor = (options) => entriesFor(PLAIN_WORDS, options);
export { findPlainWords };

const say = (hit) => `"${hit.text}" (${hit.term})${hit.instead ? `: say ${hit.instead}` : ''}`;

/**
 * Reads the visible text of every member-facing route (and its title,
 * labels and placeholders) against the list. `product` picks its section of
 * the file; `extra` adds its own entries.
 */
export async function plainWords(page, { routes, product, extra, ready, open } = {}) {
  const entries = plainWordsFor({ product, extra });
  const problems = [];
  for (const route of routes) {
    await visit(page, route, { ready, open });
    const text = await page.evaluate(() => [
      document.body.innerText,
      ...[...document.querySelectorAll('[aria-label], [title], [placeholder]')].flatMap((node) => ['aria-label', 'title', 'placeholder'].map((name) => node.getAttribute(name) ?? '')),
    ].join('\n'));
    const seen = new Set();
    for (const hit of findPlainWords(text, entries)) {
      const line = `${named(route)}: ${say(hit)}`;
      if (!seen.has(line)) problems.push(line);
      seen.add(line);
    }
  }
  return settle('G4 plain words', problems, routes.length);
}
