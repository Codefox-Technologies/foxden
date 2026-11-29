import { resolvePiping } from "@codefoxai/pampas-core";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import type { SummaryStats } from "@/lib/summary/stats";

const fallbackScope = {
  answers: {},
  fieldsByKey: new Map(),
  variables: {},
  hidden: {},
};

/** Summary has no respondent answer scope, so unresolved pipes use their fallback or disappear. */
export function resolveSummaryCopy(text: string): string {
  return resolvePiping(text, fallbackScope);
}

export function resolveSeriesCopy(series: QuestionSeries): QuestionSeries {
  return {
    ...series,
    label: resolveSummaryCopy(series.label),
    buckets: series.buckets.map((bucket) => ({
      ...bucket,
      label: resolveSummaryCopy(bucket.label),
      ...(bucket.row === undefined ? {} : { row: resolveSummaryCopy(bucket.row) }),
      ...(bucket.column === undefined ? {} : { column: resolveSummaryCopy(bucket.column) }),
    })),
  };
}

export function resolveDropOffCopy(stats: SummaryStats): SummaryStats {
  return {
    ...stats,
    dropOff: stats.dropOff.map((page) => ({
      ...page,
      title: page.title === null ? null : resolveSummaryCopy(page.title),
    })),
  };
}
