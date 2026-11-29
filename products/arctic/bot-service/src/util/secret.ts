import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant-time check of a presented shared secret. `===` returns at the first
 * differing character, so its timing tells a caller how much of a guess was
 * right. Hashing both sides first gives timingSafeEqual the equal-length inputs
 * it requires, without the length check leaking the secret's length.
 */
export function secretMatches(provided: string | undefined, expected: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(provided ?? ""), digest(expected));
}
