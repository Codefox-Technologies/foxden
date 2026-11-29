/**
 * A comment's quote (design §6.8): the passage a thread is on, as plain text of the codec's document, with
 * up to `CONTEXT_CHARS` of context each side. One module for the browser and the server, so a thread is
 * placed by the same rule wherever it is placed: no database, no DOM.
 *
 * **Plain text.** Every textblock's inline text in document order (a paragraph, a heading, a list item's
 * paragraph, a table cell's, a code block), one `\n` between textblocks. A text node is its characters
 * whatever its marks; a hard or soft break is `\n`; any other inline node (a `[[link]]`, an image) is one
 * U+FFFC. So a passage across bold, a link or two table cells reads the same on both sides.
 *
 * **`findAnchor` never guesses.** A quote found exactly once is there. Found more than once, the context
 * picks the one whose text before and after it equals the context exactly; if that is not exactly one,
 * it is ambiguous. Not found is none.
 */
import type { Node } from "@tiptap/pm/model";

/** The most characters of context kept each side of a quote. */
export const CONTEXT_CHARS = 32;

/** A doc's plain text, and the ProseMirror position before each of its characters (strictly increasing). */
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

/** The ProseMirror range [from, to) the characters [start, end) span. */
export function rangeOf(plain: PlainText, start: number, end: number): { from: number; to: number } {
  return { from: plain.at[start]!, to: plain.at[end - 1]! + 1 };
}

/** Never cuts a surrogate pair in two: an index inside one moves to its edge. */
function edge(text: string, i: number, forward: boolean): number {
  const code = text.charCodeAt(i);
  return code >= 0xdc00 && code <= 0xdfff ? i + (forward ? 1 : -1) : i;
}

/** The quote at [start, end) with its context: what a thread keeps. */
export function quoteAt(text: string, start: number, end: number): { quote: string; before: string; after: string } {
  const from = Math.max(0, start - CONTEXT_CHARS);
  const to = Math.min(text.length, end + CONTEXT_CHARS);
  return { quote: text.slice(start, end), before: text.slice(edge(text, from, true), start), after: text.slice(end, edge(text, to, false)) };
}

export type Found = { found: "one"; start: number; end: number } | { found: "none" } | { found: "many"; count: number };

/** Where the quote is in `text`: once, nowhere, or in more places than its context can tell apart. */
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
