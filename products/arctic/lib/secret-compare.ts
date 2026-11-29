import { safeEqual, sha256Hex } from "@codefox/shared/crypto/purpose-keys.ts";

/**
 * The one way Arctic checks a presented secret, signature or digest against
 * the value it expected: constant time, and never throws.
 *
 * Both sides are hashed first, so the shared `safeEqual` always compares two
 * 64-character digests. That keeps its length check from becoming an oracle
 * for the length of a configured secret (`BOT_SERVICE_SECRET`, `CRON_SECRET`),
 * and makes the call safe for inputs of any length, including empty.
 */
export function sameSecret(got: string, expected: string): boolean {
  return safeEqual(sha256Hex(got), sha256Hex(expected));
}
