"use client";

import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { BarChart } from "@/packages/brand/react/Charts";

export function PageDaysChart({ label, days, name, values }: { label: string; days: readonly string[]; name: string; values: readonly number[] }) {
  return (
    <ChartFrame height={200}>
      {(width) => <BarChart label={label} width={width} height={200} integer categories={[...days]} series={[{ label: name, values: [...values] }]} />}
    </ChartFrame>
  );
}
