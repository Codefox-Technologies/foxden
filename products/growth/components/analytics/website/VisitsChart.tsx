"use client";

import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { BarChart, type ChartMark } from "@/packages/brand/react/Charts";

export function VisitsChart({
  label,
  days,
  visits,
  signups,
  before,
  marks,
  seriesLabel = "Visits",
}: {
  label: string;
  days: readonly string[];
  visits: readonly number[];
  signups: readonly number[] | null;
  before: readonly number[] | null;
  marks: readonly ChartMark[];
  seriesLabel?: string;
}) {
  return (
    <ChartFrame height={240}>
      {(width) => (
        <BarChart
          label={label}
          width={width}
          height={240}
          integer
          categories={[...days]}
          marks={marks}
          series={[
            { label: seriesLabel, values: [...visits] },
            ...(before ? [{ label: `${seriesLabel}, the period compared`, values: [...before], tone: "neutral" as const }] : []),
            ...(signups ? [{ label: "Sign-ups", values: [...signups] }] : []),
          ]}
        />
      )}
    </ChartFrame>
  );
}
