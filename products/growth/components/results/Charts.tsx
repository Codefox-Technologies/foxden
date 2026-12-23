"use client";

import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { BarChart, LineChart } from "@/packages/brand/react/Charts";

/**
 * Counts only, on an axis from zero, with every bucket present. A client island: the frame measures and
 * the axis is a function.
 */

type Series = ReadonlyArray<{ label: string; values: readonly number[] }>;

/** "6 h", "1 d 6 h", "2 d". */
export const hoursWords = (h: number | string): string => {
  const n = Number(h);
  if (n < 24) return `${n} h`;
  const days = Math.floor(n / 24);
  const rest = n % 24;
  return rest ? `${days} d ${rest} h` : `${days} d`;
};

export function WeeksChart({ label, weeks, series, stacked = false }: { label: string; weeks: readonly string[]; series: Series; stacked?: boolean }) {
  return (
    <ChartFrame height={220}>
      {(width) => <BarChart label={label} width={width} height={220} integer stacked={stacked} categories={[...weeks]} series={series.map((s) => ({ label: s.label, values: [...s.values] }))} />}
    </ChartFrame>
  );
}

/** Opens are "at least". */
export function OpensChart({ label, hours, opened, clicked, usual }: { label: string; hours: readonly number[]; opened: readonly number[]; clicked: readonly number[]; usual: readonly number[] | null }) {
  const series = [
    { label: "Opened, at least", values: [...opened] },
    { label: "Clicked", values: [...clicked] },
    ...(usual ? [{ label: "Your usual opens", values: [...usual] }] : []),
  ];
  return <ChartFrame height={240}>{(width) => <LineChart label={label} width={width} height={240} x={[...hours]} xFormat={hoursWords} series={series} />}</ChartFrame>;
}
