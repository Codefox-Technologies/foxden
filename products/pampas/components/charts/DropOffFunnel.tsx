"use client";

import { Funnel } from "@/packages/brand/react/Charts";
import type { SummaryStats } from "@/lib/summary/stats";
import { formatCount, pageName } from "./format";
import { QuestionCard } from "./QuestionCard";

/**
 * Where people stop: everyone who started, how many reached each page, and
 * how many submitted. A draft sits on the page its respondent left on, so a
 * page is reached by everyone who started less those who left before it.
 */
export function DropOffFunnel({ stats }: { stats: SummaryStats }) {
  const started = stats.submitted + stats.dropOff.reduce((sum, page) => sum + page.drafts, 0);
  let left = 0;
  const steps = stats.dropOff.map((page, index) => {
    const reached = started - left;
    left += page.drafts;
    return { label: pageName(page, index), value: reached };
  });
  return (
    <QuestionCard
      title="Where people stop"
      subtitle={`${formatCount(started)} started · each page, how many reached it`}
      footer={`Drafts are kept for ${stats.draftRetentionDays} days, so drop-off is a rolling window.`}
    >
      <Funnel
        compact
        startLabel="all who started"
        label="Drop-off funnel showing how many reached each page"
        steps={steps.length ? [...steps, { label: "Submitted", value: stats.submitted }] : []}
        format={formatCount}
        tableView="hidden"
        emptyMessage="No published pages yet."
      />
    </QuestionCard>
  );
}
