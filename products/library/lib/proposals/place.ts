/**
 * Where a suggested change sits in a doc that kept moving (design §6.7). A change is a
 * run of its base version's top-level blocks; it is placed in a live doc by those blocks, never by a guess:
 * each block is known by a fingerprint of its kind and text (`printOf`), the change carries its base
 * blocks' fingerprints and its neighbours', and a change is placed only where exactly one run of blocks
 * matches (its neighbours telling equal runs apart). Anything else is unplaced, and listed rather than
 * drawn. Pure and without Node, so the server (lib/proposals/changes.ts) and the browser
 * (components/proposals/marks.ts) print the same blocks the same way.
 */

/** What a fingerprint is taken of: a block's kind and its text. */
export interface Printable {
  type: { name: string };
  textContent: string;
}

/** cyrb53 (public domain): a fast 53-bit string hash, plenty to tell one block from another in one doc. */
function cyrb53(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36);
}

/** A block's fingerprint: its kind and text. Two blocks that read the same print the same. */
export function printOf(block: Printable): string {
  return cyrb53(`${block.type.name}\u0000${block.textContent}`);
}

/** Where a change sits in its base, as fingerprints: its blocks, and the blocks either side (null at an edge). */
export interface ChangePlace {
  prints: readonly string[];
  before: string | null;
  after: string | null;
}

/** The blocks [from, to) a change sits on in a doc whose blocks print as `doc`; from === to for an insertion. */
export type Placed = { from: number; to: number };

/**
 * Where a change sits in a doc printed as `doc`, or null when that is not exactly one place. A change with
 * blocks is placed on the one run of blocks that prints as its own, its neighbours deciding between equal
 * runs; an insertion is placed in the one gap between its two neighbours.
 */
export function placeChange(doc: readonly string[], place: ChangePlace): Placed | null {
  const k = place.prints.length;
  const fits = (i: number, side: "before" | "after") => {
    const want = place[side];
    const at = side === "before" ? i - 1 : i + k;
    return want === null ? at < 0 || at >= doc.length : doc[at] === want;
  };
  const found: number[] = [];
  for (let i = 0; i + k <= doc.length; i++) {
    let same = true;
    for (let j = 0; j < k && same; j++) same = doc[i + j] === place.prints[j];
    if (same) found.push(i);
  }
  if (k === 0) {
    // An insertion has no blocks of its own: its place is the gap both neighbours agree on.
    const gaps = found.filter((i) => fits(i, "before") && fits(i, "after"));
    return gaps.length === 1 ? { from: gaps[0]!, to: gaps[0]! } : null;
  }
  if (found.length === 1) return { from: found[0]!, to: found[0]! + k };
  // Equal runs are told apart by their neighbours: both, else either.
  for (const test of [(i: number) => fits(i, "before") && fits(i, "after"), (i: number) => fits(i, "before"), (i: number) => fits(i, "after")]) {
    const left = found.filter(test);
    if (left.length === 1) return { from: left[0]!, to: left[0]! + k };
    if (left.length > 1) return null;
  }
  return null;
}
