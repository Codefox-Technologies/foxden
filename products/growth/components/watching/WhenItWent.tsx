"use client";

import { SectionHead } from "@/packages/brand/react/Frame";
import { FluidColumns } from "@/packages/brand/react/FluidCharts";
import { figure } from "@/lib/audience/words";
import { SEND_HOUR_COPY } from "@/lib/campaigns/words";
import type { WhenItWent as Went } from "@/lib/campaigns/send-hour";
import "./watching.css";

const two = (n: number) => String(n).padStart(2, "0");

export function WhenItWent({ went }: { went: Went }) {
  const people = (n: number) => `${figure(n)} ${n === 1 ? "person" : "people"}`;
  return (
    <section className="growth-stack">
      <SectionHead
        title={SEND_HOUR_COPY.whenItWent}
        aside={`${people(went.ownHour)} at their own hour and ${people(went.audienceHour)} at the audience's, within ${went.windowHours} hours of its release, each hour in UTC.`}
      />
      <div className="growth-watch-chart">
        <FluidColumns
          label="Sent each hour of the window"
          integer
          format={(v) => String(v)}
          legend={[
            { key: "own", label: SEND_HOUR_COPY.ownHour, tone: "accent" },
            { key: "audience", label: SEND_HOUR_COPY.audienceHour, tone: "neutral" },
          ]}
          groups={went.hours.map((h) => ({
            label: `${two(new Date(h.at).getUTCHours())}:00`,
            bars: [
              { key: "own", value: h.own, tone: "accent" },
              { key: "audience", value: h.audience, tone: "neutral" },
            ],
          }))}
        />
      </div>
      <div className="growth-muted">{SEND_HOUR_COPY.honesty}</div>
    </section>
  );
}
