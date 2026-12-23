import { midpoint } from "@codefox/shared/list/midpoint.ts";

/**
 * Compared byte by byte under COLLATE "C". A key never ends in the lowest digit, so there is always room
 * below it.
 */
export function keyBetween(before: string | null, after: string | null): string {
  if (before !== null && after !== null && before >= after) throw new Error(`sort keys out of order: ${before} >= ${after}`);
  return midpoint(before ?? "", after);
}
