import { createHmac } from "node:crypto";

/**
 * Past `perDay` Growth samples instead of reading in arrival order, which would favour the morning: each mention
 * carries `u`, a keyed hash in [0, 1), and is read only while `u < r`, the day's rate `min(1, perDay / projected)`.
 * Pure.
 */

const DAY_MS = 86_400_000;
const HOUR_SHARE = 1 / 24;

export function sampleU(key: string, day: string, source: string, remoteId: string): number {
  const digest = createHmac("sha256", key).update(`${day}\n${source}\n${remoteId}`).digest();
  // 48 bits are plenty for a share and fit a double exactly.
  return digest.readUIntBE(0, 6) / 2 ** 48;
}

/** The share of the UTC day `day` (YYYY-MM-DD) gone at `now`: 0 before it starts, 1 once it is over. */
export function dayShareGone(day: string, now: Date): number {
  const start = Date.parse(`${day}T00:00:00Z`);
  return Math.min(1, Math.max(0, (now.getTime() - start) / DAY_MS));
}

export function sampleRate(input: { perDay: number; countSoFar: number; shareGone: number; dayBefore?: number }): number {
  const { perDay, countSoFar, shareGone } = input;
  if (perDay <= 0) return 0;
  // In the first hour a few minutes are read as an hour's worth, with the day before as the floor: a busy morning never
  // reads everything just because the day is young.
  const projected = shareGone >= 1 ? countSoFar : shareGone >= HOUR_SHARE ? countSoFar / shareGone : Math.max(input.dayBefore ?? 0, countSoFar / HOUR_SHARE);
  if (projected <= perDay) return 1;
  return perDay / projected;
}

export function sampledIn(u: number, rates: readonly number[]): boolean {
  return rates.some((r) => u < r);
}
