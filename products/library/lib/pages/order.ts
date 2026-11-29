import { alphabet } from "@/lib/ids";

/**
 * Sibling order (`pages.sort_key`, compared byte by byte under COLLATE "C"): a key strictly between two
 * neighbours, so a drag rewrites one row. Keys are base-62 fractions over `lib/ids`' alphabet, which
 * is in byte order; `null` is the open end of the list. A key this makes never ends in the lowest
 * digit, so there is always room below it.
 */
export function keyBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) throw new Error(`sort keys out of order: ${before} >= ${after}`);
  return midpoint(before ?? "", after);
}

function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // The shared prefix stays; the midpoint is found in what follows it.
    let n = 0;
    while ((a[n] ?? alphabet[0]) === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const low = a ? alphabet.indexOf(a[0]!) : 0;
  const high = b !== null ? alphabet.indexOf(b[0]!) : alphabet.length;
  if (high - low > 1) return alphabet[Math.round((low + high) / 2)]!;
  // Adjacent digits: keep the lower one and look for room after it.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return alphabet[low]! + midpoint(a.slice(1), null);
}
