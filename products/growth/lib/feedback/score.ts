import type { SurveyKind } from "@/lib/db/schema";

/**
 * recommend: the share of high answers minus the share of low ones, -100 to +100; its margin is 1.96 standard errors
 * of a difference of two shares of one sample: sqrt((p + d - (p - d)^2) / n). rating: the share of high answers, with
 * a share's margin. Under `min` answers the figures are null and the counts stay.
 */

export interface Counts {
  n: number;
  high: number;
  middle: number;
  low: number;
  sum?: number;
}

export interface Figure extends Counts {
  enough: boolean;
  /** Null under the minimum. */
  score: number | null;
  /** 95 times in 100, in the same points. */
  margin: number | null;
  /** Null for recommend and under the minimum. */
  average: number | null;
}

const round = (x: number): number => {
  const r = Math.round(x);
  return Object.is(r, -0) ? 0 : r;
};

export function figureOf(kind: SurveyKind, counts: Counts, min: number): Figure {
  const { n, high, low } = counts;
  const enough = n > 0 && n >= min;
  if (!enough) return { ...counts, enough: false, score: null, margin: null, average: null };
  const p = high / n;
  if (kind === "recommend") {
    const d = low / n;
    const diff = p - d;
    const variance = Math.max(0, p + d - diff * diff);
    return { ...counts, enough, score: round(100 * diff), margin: round(100 * 1.96 * Math.sqrt(variance / n)), average: null };
  }
  const average = counts.sum === undefined ? null : Math.round((counts.sum / n) * 10) / 10;
  return { ...counts, enough, score: round(100 * p), margin: round(100 * 1.96 * Math.sqrt((p * (1 - p)) / n)), average };
}

export function bandOf(score: number, bands: { lowUpTo: number; highFrom: number }): "low" | "middle" | "high" {
  if (score <= bands.lowUpTo) return "low";
  if (score >= bands.highFrom) return "high";
  return "middle";
}
