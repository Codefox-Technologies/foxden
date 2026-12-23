import { createHash } from "node:crypto";
import type { PageTestLetter } from "@/lib/db/schema";
import { visitorKeys } from "./visits";

/**
 * Which of a running test's variants a view gets, computed at each view and stored nowhere: no cookie, no identifier.
 * A visitor a site remembers here is drawn by their visitor id; anyone else by their address bucket, the browser
 * string, the test and the UTC day. A program, and any request the counting does not count, gets variant A. A variant
 * with weight 0 is never drawn.
 */

export const VARIANT_FIELD = "page_variant";

export interface TestVariant {
  id: string;
  letter: PageTestLetter;
  /** A whole percent, or null for an even share. */
  weight: number | null;
}

/** Its own where every variant has one, else an even split that adds up to 100, the remainder on the last. */
export function weightsOf(variants: ReadonlyArray<Pick<TestVariant, "weight">>): number[] {
  if (variants.length && variants.every((v) => v.weight !== null)) return variants.map((v) => v.weight!);
  const share = Math.floor(100 / Math.max(variants.length, 1));
  return variants.map((_, i) => (i === variants.length - 1 ? 100 - share * (variants.length - 1) : share));
}

/** Whether weights may run: whole percents from 0 to 100, at least one above 0, adding up to exactly 100. */
export function weightsAddUp(weights: readonly number[]): boolean {
  return weights.length >= 2 && weights.every((w) => Number.isInteger(w) && w >= 0 && w <= 100) && weights.some((w) => w > 0) && weights.reduce((a, b) => a + b, 0) === 100;
}

/** A point in [0, 100) from a key: the first 48 bits of its SHA-256. */
export function pointOf(key: string): number {
  const digest = createHash("sha256").update(key).digest();
  return (digest.readUIntBE(0, 6) / 2 ** 48) * 100;
}

export function variantAt<T extends TestVariant>(variants: readonly T[], point: number): T {
  const weights = weightsOf(variants);
  let edge = 0;
  for (const [i, v] of variants.entries()) {
    edge += weights[i]!;
    if (weights[i]! > 0 && point < edge) return v;
  }
  return [...variants].reverse().find((_, i) => weights[variants.length - 1 - i]! > 0) ?? variants[0]!;
}

export interface Viewer {
  visitorId: string | null;
  ip: string | null;
  userAgent: string;
  /** The UTC day of the view, `2026-12-06`. */
  day: string;
  /** Whether the counting counts this request (a person's view): a program, or anything not counted, gets A. */
  countable: boolean;
}

/** The variant this view gets. */
export function assignVariant<T extends TestVariant>(test: { id: string; variants: readonly T[] }, viewer: Viewer): T {
  const a = test.variants.find((v) => v.letter === "A") ?? test.variants[0]!;
  if (!viewer.countable) return a;
  const key = viewer.visitorId
    ? `visitor:${viewer.visitorId}:${test.id}`
    : `day:${visitorKeys(viewer.ip)[0]!.key}:${viewer.userAgent.slice(0, 120)}:${test.id}:${viewer.day}`;
  return variantAt(test.variants, pointOf(key));
}
