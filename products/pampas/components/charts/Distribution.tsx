"use client";

import { BarChart } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { answersLine, formatCount } from "./format";
import { hasNpsScale, npsBreakdown, npsGroups, signedScore } from "./nps";
import { QuestionCard } from "./QuestionCard";

export function Distribution({ series }: { series: QuestionSeries }) {
  const nps = hasNpsScale(series) ? npsBreakdown(series) : null;
  const buckets = series.answered === 0 ? [] : series.buckets;
  const scale = series.buckets.length ? `${series.buckets[0]!.label} to ${series.buckets.at(-1)!.label}` : "";
  const most = buckets.reduce<(typeof buckets)[number] | undefined>((best, bucket) => bucket.count > (best?.count ?? 0) ? bucket : best, undefined);
  const footer = [
    series.numeric && `Average ${formatCount(series.numeric.mean)}`,
    most && `Most common ${most.label}`,
    nps && nps.total > 0 && `${formatCount(nps.promoters)} promoters, ${formatCount(nps.passives)} passives, ${formatCount(nps.detractors)} detractors`,
  ].filter(Boolean).join(" · ");
  return (
    <QuestionCard
      title={series.label}
      subtitle={`${answersLine(series.answered)}${scale ? ` on a ${scale} ${series.type === "rating" ? "rating" : "scale"}` : ""}`}
      figure={nps && nps.total > 0 ? `NPS ${signedScore(nps.score)}` : series.numeric ? `${formatCount(series.numeric.mean)} average` : undefined}
      footer={footer || undefined}
    >
      <ChartFrame height={nps ? 284 : 240}>
        {(width) => (
          <BarChart
            label={`Distribution chart showing ${series.label}`}
            categories={buckets.map((bucket) => bucket.label)}
            series={[{ label: "Responses", values: buckets.map((bucket) => bucket.count), series: 1 }]}
            groups={nps ? npsGroups(nps) : undefined}
            width={width}
            height={nps ? 284 : 240}
            format={formatCount}
            tableView="hidden"
            emptyMessage="No responses yet."
          />
        )}
      </ChartFrame>
    </QuestionCard>
  );
}
