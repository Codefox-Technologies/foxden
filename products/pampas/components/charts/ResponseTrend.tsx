"use client";

import { BarChart } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import type { ResponseTimeline } from "@/lib/summary/stats";
import { formatCount } from "./format";
import { QuestionCard } from "./QuestionCard";

export function ResponseTrend({ timeline }: { timeline: ResponseTimeline }) {
  const { points, granularity } = timeline;
  const busiest = points.reduce<(typeof points)[number] | undefined>((best, point) => point.count > (best?.count ?? 0) ? point : best, undefined);
  return (
    <QuestionCard
      title="Responses over time"
      subtitle={`Responses received per ${granularity}`}
      footer={busiest ? `Busiest ${granularity}: ${busiest.label}, ${formatCount(busiest.count)}` : undefined}
    >
      <ChartFrame height={240}>
        {(width) => (
          <BarChart
            label="Chart showing responses received over time"
            categories={points.map((point) => point.label)}
            series={[{ label: "Responses", values: points.map((point) => point.count), tone: "accent" }]}
            width={width}
            height={240}
            format={formatCount}
            tableView="hidden"
            emptyMessage="No responses yet."
          />
        )}
      </ChartFrame>
    </QuestionCard>
  );
}
