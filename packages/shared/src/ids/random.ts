import { randomBytes } from "node:crypto";

/**
 * `length` characters drawn uniformly by rejection sampling, the same distribution as nanoid. The default alphabet
 * and length of 21 match `nanoid()`, so stored ids and tokens in links keep their shape.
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
