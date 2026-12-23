import { safeEqual, sha256Hex } from "@codefox/shared/crypto/purpose-keys.ts";

/**
 * Constant time, never throws. Both sides are hashed first, so the comparison cannot reveal the length of a
 * configured secret and any input is safe, empty included.
 */
export function sameSecret(got: string, expected: string): boolean {
  return safeEqual(sha256Hex(got), sha256Hex(expected));
}
