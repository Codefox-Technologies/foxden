/**
 * The passage a thread is on, as plain text, with up to `CONTEXT_CHARS` each side. One module for the
 * browser and the server, so a thread is placed by the same rule: no database, no DOM.
 * Plain text is every textblock's inline text in document order, one `\n` between textblocks; a hard or
 * soft break is `\n`; any other inline node is one U+FFFC.
 * `findAnchor` never guesses: found more than once, the context must match exactly one place, else it is
 * ambiguous.
 */
import type { Node } from "@tiptap/pm/model";

/** The most characters of context kept each side of a quote. */
export const CONTEXT_CHARS = 32;

export interface PlainText {
  text: string;
  at: Int32Array;
}

const OBJECT = "￼";
const BREAKS = new Set(["hardBreak", "softBreak"]);

export function plainText(doc: Node): PlainText {
  let text = "";
  const at: number[] = [];
  let lastEnd = -1;
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // The break between two textblocks sits at the end of the first one's content.
    if (lastEnd >= 0) {
      text += "\n";
      at.push(lastEnd);
    }
    node.forEach((child, offset) => {
      const p = pos + 1 + offset;
      if (child.isText) {
        text += child.text!;
        for (let i = 0; i < child.text!.length; i++) at.push(p + i);
      } else {
        text += BREAKS.has(child.type.name) ? "\n" : OBJECT;
        at.push(p);
      }
    });
    lastEnd = pos + 1 + node.content.size;
    return false;
  });
  return { text, at: Int32Array.from(at) };
}

/** The first index whose position is at least `pos`. */
function firstAtOrAfter(at: Int32Array, pos: number): number {
  let lo = 0;
  let hi = at.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (at[mid]! < pos) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The characters [start, end) a ProseMirror range [from, to) covers, or null when it covers none. */
export function offsetsOf(plain: PlainText, from: number, to: number): { start: number; end: number } | null {
  const start = firstAtOrAfter(plain.at, from);
  const end = firstAtOrAfter(plain.at, to);
  return end > start ? { start, end } : null;
}

export function rangeOf(plain: PlainText, start: number, end: number): { from: number; to: number } {
  return { from: plain.at[start]!, to: plain.at[end - 1]! + 1 };
}

/** Never cuts a surrogate pair in two: an index inside one moves to its edge. */
function edge(text: string, i: number, forward: boolean): number {
  const code = text.charCodeAt(i);
  return code >= 0xdc00 && code <= 0xdfff ? i + (forward ? 1 : -1) : i;
}

export function quoteAt(text: string, start: number, end: number): { quote: string; before: string; after: string } {
  const from = Math.max(0, start - CONTEXT_CHARS);
  const to = Math.min(text.length, end + CONTEXT_CHARS);
  return { quote: text.slice(start, end), before: text.slice(edge(text, from, true), start), after: text.slice(end, edge(text, to, false)) };
}

export type Found = { found: "one"; start: number; end: number } | { found: "none" } | { found: "many"; count: number };

export function findAnchor(text: string, quote: string, before = "", after = ""): Found {
  if (!quote) return { found: "none" };
  const hits: number[] = [];
  for (let i = text.indexOf(quote); i !== -1; i = text.indexOf(quote, i + 1)) hits.push(i);
  if (hits.length === 0) return { found: "none" };
  if (hits.length === 1) return { found: "one", start: hits[0]!, end: hits[0]! + quote.length };
  const fits = hits.filter(
    (i) => (!before || (i >= before.length && text.slice(i - before.length, i) === before)) && (!after || text.slice(i + quote.length, i + quote.length + after.length) === after),
  );
  if (fits.length === 1 && (before || after)) return { found: "one", start: fits[0]!, end: fits[0]! + quote.length };
  return { found: "many", count: hits.length };
}
