import { createHash, timingSafeEqual } from "node:crypto";

/**
 * Constant time. Both sides are hashed first, because timingSafeEqual needs equal lengths and a length check
 * would leak the secret's.
 */
export function secretMatches(provided: string | undefined, expected: string): boolean {
  const digest = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(digest(provided ?? ""), digest(expected));
}
