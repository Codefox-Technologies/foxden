"use client";

import { Legend, PartsBar } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { Figure } from "@/packages/brand/react/Figures";
import { Icon } from "@/packages/brand/react/icons";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { formatCount } from "./format";
import { npsBreakdown, npsParts, signedScore } from "./nps";

/** The overview's lead tile when the form asks a 0 to 10 question: the score the form exists to produce. */
export function NpsTile({ series }: { series: QuestionSeries }) {
  const nps = npsBreakdown(series);
  const parts = npsParts(nps);
  return (
    <Figure
      lead
      icon={<Icon name="gauge" />}
      name="Net Promoter Score"
      value={signedScore(nps.score)}
      foot={`${series.label} · ${formatCount(nps.total)} scored${series.numeric ? ` · average ${formatCount(series.numeric.mean)} / 10` : ""}`}
    >
      <ChartFrame height={8}>
        {(width) => <PartsBar label={`Net Promoter Score is ${signedScore(nps.score)}, from ${formatCount(nps.total)} scored answers`} width={width} size="sm" interactive={false} tableView="hidden" parts={parts} showLegend={false} format={formatCount} />}
      </ChartFrame>
      <Legend items={parts} format={formatCount} />
    </Figure>
  );
}
