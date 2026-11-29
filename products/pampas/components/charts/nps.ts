import type { ChartPart, DistributionGroup } from "@/packages/brand/react/Charts";
import type { QuestionSeries } from "@/lib/summary/aggregate";

export interface NpsBreakdown {
  detractors: number;
  passives: number;
  promoters: number;
  total: number;
  score: number;
}

/** True when the series is a 0–10 opinion scale — the only shape NPS is defined on. */
export function hasNpsScale(series: QuestionSeries): boolean {
  return series.buckets.length === 11
    && series.buckets.every((bucket, index) => Number(bucket.id) === index);
}

export function npsBreakdown(series: QuestionSeries): NpsBreakdown {
  const counts = hasNpsScale(series) ? series.buckets.map((bucket) => bucket.count) : [];
  const detractors = counts.slice(0, 7).reduce((sum, count) => sum + count, 0);
  const passives = counts.slice(7, 9).reduce((sum, count) => sum + count, 0);
  const promoters = counts.slice(9).reduce((sum, count) => sum + count, 0);
  const total = detractors + passives + promoters;
  const score = total ? Math.round(((promoters - detractors) / total) * 100) : 0;
  return { detractors, passives, promoters, total, score };
}

/** "+20", "0", "-15": an NPS is signed. */
export function signedScore(score: number): string {
  return score > 0 ? `+${score}` : String(score);
}

/** The three groups on the diverging pair, never the status tones. */
export function npsParts({ detractors, passives, promoters }: NpsBreakdown): ChartPart[] {
  return [
    { label: "Promoters", value: promoters, tone: "diverging-5" },
    { label: "Passives", value: passives, tone: "diverging-3" },
    { label: "Detractors", value: detractors, tone: "diverging-1" },
  ];
}

export function npsGroups({ detractors, passives, promoters }: NpsBreakdown): DistributionGroup[] {
  return [
    { label: "Detractors", from: 0, to: 6, tone: "diverging-1", value: detractors },
    { label: "Passives", from: 7, to: 8, tone: "diverging-3", value: passives },
    { label: "Promoters", from: 9, to: 10, tone: "diverging-5", value: promoters },
  ];
}
