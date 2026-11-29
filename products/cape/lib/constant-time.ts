import { safeEqual } from "@codefox/shared/crypto/purpose-keys.ts";

/** Constant-time comparison of two strings; unequal lengths are simply unequal. The suite's one is `safeEqual`. */
export function constantTimeEquals(a: string, b: string): boolean {
  return safeEqual(a, b);
}
