/**
 * A manual order kept as a sort key: strings compared byte by byte (`COLLATE "C"`, and JavaScript's `<` agrees),
 * so a move writes one row. Dependency-free: a board asks in the browser.
 */

/** A sort key's digits, base 62, in byte order. */
export const SORT_KEY_DIGITS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const ZERO = SORT_KEY_DIGITS[0]!;

/**
 * Strictly between `a` and `b`, each read as 0.<digits>; `""` is zero and a null `b` is one. Neither may end in
 * the lowest digit, and the answer never does, so there is always room below it. The caller checks that `a` is
 * before `b`.
 */
export function midpoint(a: string, b: string | null): string {
  if (b !== null) {
    // The longest common prefix (a read as padded with zeros) stays; the midpoint is found in what follows it.
    let n = 0;
    while ((a[n] ?? ZERO) === b[n]) n++;
    if (n > 0) return b.slice(0, n) + midpoint(a.slice(n), b.slice(n));
  }
  const low = a ? SORT_KEY_DIGITS.indexOf(a[0]!) : 0;
  const high = b !== null ? SORT_KEY_DIGITS.indexOf(b[0]!) : SORT_KEY_DIGITS.length;
  if (high - low > 1) return SORT_KEY_DIGITS[Math.round((low + high) / 2)]!;
  // Adjacent digits: b's first digit alone is between them when b goes on; else keep a's and look for room after it.
  if (b !== null && b.length > 1) return b.slice(0, 1);
  return SORT_KEY_DIGITS[low]! + midpoint(a.slice(1), null);
}
