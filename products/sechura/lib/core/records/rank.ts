/**
 * A fractional index: a key is a string compared byte by byte (the column is `COLLATE "C"`, and
 * JavaScript's `<` agrees for these characters), so a move writes one row and never renumbers its
 * neighbours.
 * A key is an integer part, whose first character says how long it is, then a base-62 fraction with no
 * trailing zero, so every place has one key. Appending steps the integer part, so keys stay short.
 * Pure: no database and no DOM.
 */
import { midpoint, SORT_KEY_DIGITS } from "@codefox/shared/list/midpoint.ts";

export type Place = { before: string } | { after: string } | { to: "top" | "bottom" };

/** The fraction between two others is the suite's too (`midpoint`). */
export const DIGITS = SORT_KEY_DIGITS;
const ZERO = DIGITS[0]!;
/** A key can't be placed before it, so it is never handed out. */
const SMALLEST = `A${ZERO.repeat(26)}`;

const bad = (key: string, why: string) => new Error(`Invalid rank "${key}": ${why}`);

function integerLength(head: string): number {
  if (head >= "a" && head <= "z") return head.charCodeAt(0) - 97 + 2;
  if (head >= "A" && head <= "Z") return 90 - head.charCodeAt(0) + 2;
  throw bad(head, "its first character isn't a letter");
}

function integerPart(key: string): string {
  const n = integerLength(key[0] ?? "");
  if (n > key.length) throw bad(key, "it is shorter than its integer part");
  return key.slice(0, n);
}

export function isRank(key: unknown): key is string {
  if (typeof key !== "string" || !key || key === SMALLEST) return false;
  try {
    const int = integerPart(key);
    for (const c of key.slice(1)) if (!DIGITS.includes(c)) return false;
    return !key.slice(int.length).endsWith(ZERO);
  } catch {
    return false;
  }
}

function check(key: string): void {
  if (!isRank(key)) throw bad(key, "not a rank");
}

function increment(int: string): string | null {
  const [head, ...digits] = int.split("");
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = DIGITS.indexOf(digits[i]!) + 1;
    if (d < DIGITS.length) { digits[i] = DIGITS[d]!; return head + digits.join(""); }
    digits[i] = ZERO;
  }
  // Carried out of every digit: the next head, one digit longer (or shorter, below zero).
  if (head === "Z") return `a${ZERO}`;
  if (head === "z") return null;
  const next = String.fromCharCode(head!.charCodeAt(0) + 1);
  if (next > "a") digits.push(ZERO); else digits.pop();
  return next + digits.join("");
}

function decrement(int: string): string | null {
  const [head, ...digits] = int.split("");
  const top = DIGITS[DIGITS.length - 1]!;
  for (let i = digits.length - 1; i >= 0; i--) {
    const d = DIGITS.indexOf(digits[i]!) - 1;
    if (d >= 0) { digits[i] = DIGITS[d]!; return head + digits.join(""); }
    digits[i] = top;
  }
  if (head === "a") return `Z${top}`;
  if (head === "A") return null;
  const next = String.fromCharCode(head!.charCodeAt(0) - 1);
  if (next < "Z") digits.push(top); else digits.pop();
  return next + digits.join("");
}

/**
 * Null on either side is the open end. Throws when `a` isn't before `b`: the caller has read its
 * neighbours wrong.
 */
export function rankBetween(a: string | null, b: string | null): string {
  if (a !== null) check(a);
  if (b !== null) check(b);
  if (a !== null && b !== null && a >= b) throw new Error(`Rank "${a}" isn't before "${b}"`);
  if (a === null) {
    if (b === null) return `a${ZERO}`;
    const ib = integerPart(b);
    const fb = b.slice(ib.length);
    if (ib === SMALLEST) return ib + midpoint("", fb);
    if (ib < b) return ib;
    const down = decrement(ib);
    if (down === null) throw new Error("No rank is left before the first one");
    return down;
  }
  const ia = integerPart(a);
  const fa = a.slice(ia.length);
  if (b === null) {
    const up = increment(ia);
    return up === null ? ia + midpoint(fa, null) : up;
  }
  const ib = integerPart(b);
  if (ia === ib) return ia + midpoint(fa, b.slice(ib.length));
  const up = increment(ia);
  if (up === null) throw new Error("No rank is left after the last one");
  return up < b ? up : ia + midpoint(fa, null);
}

/**
 * For a block of `n` records at the top of a board whose first key is `first` (null: empty). Each later
 * record takes `rankBetween(previous, next)`. The block starts `n` integer steps before `first`: placing
 * them one by one into a single gap would grow the keys.
 */
export function rankBlockStart(first: string | null, n: number): string {
  if (first === null) return rankBetween(null, null);
  let key = first;
  for (let i = 0; i < Math.max(1, n); i++) key = rankBetween(null, key);
  return key;
}
