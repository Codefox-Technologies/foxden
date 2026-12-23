import type { ScoreModel, Threshold } from "./model";

/**
 * The one formula every path uses. Points are added in the order of their activity's time, and after each addition no
 * score goes above the ceiling. Client-safe, so the ledger's "worth now" is the same arithmetic.
 */

const DAY_MS = 86_400_000;

export function faded(points: number, ms: number, halfLifeDays: number | null): number {
  if (halfLifeDays === null || ms <= 0) return points;
  return points * 0.5 ** (ms / DAY_MS / halfLifeDays);
}

export interface Award {
  points: number;
  /** When its activity happened, in ms. */
  at: number;
}

export function scoreAt(awards: readonly Award[], model: Pick<ScoreModel, "half_life_days" | "ceiling">, now: number): number {
  let value = 0;
  let last: number | null = null;
  for (const a of awards) {
    if (last !== null) value = faded(value, a.at - last, model.half_life_days);
    value += a.points;
    if (model.ceiling !== null && value > model.ceiling) value = model.ceiling;
    last = a.at;
  }
  return last === null ? 0 : faded(value, now - last, model.half_life_days);
}

/** A stored value: four decimals; within 0.05 of zero is zero. */
export const stored = (value: number): number => (Math.abs(value) < 0.05 ? 0 : Math.round(value * 10_000) / 10_000);

export function bandIndex(thresholds: readonly Threshold[], value: number): number {
  let i = -1;
  thresholds.forEach((t, k) => {
    if (Math.round(value) >= t.points) i = k;
  });
  return i;
}

export function passed(thresholds: readonly Threshold[], from: number, to: number): Array<{ threshold: Threshold; direction: "up" | "down" }> {
  const out: Array<{ threshold: Threshold; direction: "up" | "down" }> = [];
  for (let k = from + 1; k <= to; k++) out.push({ threshold: thresholds[k]!, direction: "up" });
  for (let k = from; k > to; k--) out.push({ threshold: thresholds[k]!, direction: "down" });
  return out;
}
