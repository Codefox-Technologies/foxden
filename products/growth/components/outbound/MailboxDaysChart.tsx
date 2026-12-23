"use client";

import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { BarChart } from "@/packages/brand/react/Charts";

/** By UTC day. */
export function MailboxDaysChart({ days, caps, sends }: { days: readonly string[]; caps: readonly number[]; sends: readonly number[] }) {
  return (
    <ChartFrame height={220}>
      {(width) => (
        <BarChart
          label="Sends against the daily cap"
          width={width}
          height={220}
          integer
          categories={[...days]}
          series={[
            { label: "Cap", values: [...caps] },
            { label: "Sent", values: [...sends] },
          ]}
        />
      )}
    </ChartFrame>
  );
}
