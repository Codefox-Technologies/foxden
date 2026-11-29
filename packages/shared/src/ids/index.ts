import { randomBytes } from "node:crypto";
import { randomId } from "./random.ts";

export { randomId, URL_ALPHABET } from "./random.ts";

/**
 * The suite's two id shapes, written once. Every product mints
 * `<prefix>_<tail>` ids; they differ only in the tail, and the tail of an
 * id already stored is a contract, so each shape here reproduces its
 * product's original byte for byte in alphabet, length and distribution.
 * The prefix vocabulary stays in each product, as its own `IdPrefix` type.
 *
 * - `time-sortable` (Admin, Fennec): 9 base-32 characters of `Date.now()`
 *   then 12 random characters of a crockford-ish alphabet with no i/l/o/u.
 *   256 is a multiple of 32, so `byte % 32` is uniform.
 * - `random` (Pampas, Corsac, Cape, Library): `length` characters drawn
 *   uniformly from `alphabet` by rejection sampling, the same distribution
 *   nanoid's `customAlphabet` gave, with no dependency (`random.ts`).
 */

/** Admin's and Fennec's tail alphabet: digits and lowercase, no i/l/o/u. */
export const SORTABLE_ALPHABET = "0123456789abcdefghjkmnpqrstvwxyz";

/** The 62-character alphabet of the 16-character ids. */
export const ALPHANUMERIC_ALPHABET = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

export type IdShape = { kind: "time-sortable" } | { kind: "random"; alphabet: string; length: number };

function sortableTail(): string {
  const time = Date.now().toString(32).padStart(9, "0");
  const rand = Array.from(randomBytes(12), (b) => SORTABLE_ALPHABET[b % 32]).join("");
  return `${time}${rand}`;
}

/** `newId(prefix)` for one product, in one of the shapes above. */
export function createIdFactory<P extends string = string>(shape: IdShape): (prefix: P) => string {
  if (shape.kind === "time-sortable") return (prefix) => `${prefix}_${sortableTail()}`;
  const { alphabet, length } = shape;
  return (prefix) => `${prefix}_${randomId(length, alphabet)}`;
}
