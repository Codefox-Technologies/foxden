import { randomBytes } from "node:crypto";

/**
 * `randomId(length, alphabet?)`: `length` characters drawn uniformly from
 * `alphabet` with node:crypto, by rejection sampling. It replaces nanoid's
 * `nanoid(length)` and `customAlphabet(alphabet, length)()` and keeps their
 * distribution, so an id or token already stored or sitting in a link keeps
 * its alphabet and length. Dependency-free (node:crypto only).
 *
 * The default alphabet is nanoid's own URL alphabet (64 characters, so the
 * default length of 21 matches `nanoid()`).
 */

/** nanoid's default alphabet: `A-Za-z0-9_-`, in nanoid's order. */
export const URL_ALPHABET = "useandom-26T198340PX75pxJACKVERYMINDBUSHWOLF_GQZbfghjklqvwyzrict";

export function randomId(length = 21, alphabet: string = URL_ALPHABET): string {
  if (!Number.isInteger(length) || length < 0) throw new Error("id length must be a non-negative integer");
  if (alphabet.length < 2 || alphabet.length > 256) throw new Error("id alphabet must have 2 to 256 characters");
  // The smallest all-ones mask covering the alphabet; bytes past it are
  // rejected, so every character is equally likely.
  const mask = (2 << Math.floor(Math.log2(alphabet.length - 1))) - 1;
  const step = Math.ceil((1.6 * mask * Math.max(length, 1)) / alphabet.length);
  let out = "";
  while (out.length < length) {
    for (const byte of randomBytes(step)) {
      const i = byte & mask;
      if (i < alphabet.length) {
        out += alphabet[i];
        if (out.length === length) break;
      }
    }
  }
  return out;
}
