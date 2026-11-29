"use client";

/**
 * Choice counts as horizontal bars, on the library's HBars, most chosen first
 * and all in one colour (the bars compare counts, not categories). A picture-choice question shows each option's picture, which
 * an SVG row cannot, so it is the library's List: the picture, the option, a
 * Meter for its share and the count, every one of them text a reader reads.
 */
import { HBars } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { List, ListItem } from "@/packages/brand/react/List";
import { Meter } from "@/packages/brand/react/Notice";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { answersLine, bucketName, foldCategories, FOLDED_ID, formatCount } from "./format";
import { QuestionCard } from "./QuestionCard";

interface BarChartProps {
  series: QuestionSeries;
  thumbnails?: Record<string, string>;
}

export function BarChart({ series, thumbnails = {} }: BarChartProps) {
  const buckets = foldCategories([...series.buckets].sort((a, b) => b.count - a.count));
  const label = `Bar chart showing ${series.label}`;
  const subtitle = `${answersLine(series.answered)} · ${series.chart === "bars_multi" ? "pick any, so shares add up past 100%" : "pick one"}`;

  if (series.answered > 0 && buckets.some((bucket) => thumbnails[bucket.id])) {
    const maximum = Math.max(1, ...buckets.map((bucket) => bucket.count));
    return (
      <QuestionCard title={series.label} subtitle={subtitle}>
        <List label={label} variant="striped">
          {buckets.map((bucket) => (
            <ListItem
              key={bucket.id}
              lead={thumbnails[bucket.id] ? <img src={thumbnails[bucket.id]} alt="" width={32} height={32} /> : undefined}
              title={bucketName(bucket)}
              trail={<Meter label={`${bucketName(bucket)}, ${formatCount(bucket.count)} answers`} value={bucket.count} max={maximum} tone="accent" inline />}
              meta={formatCount(bucket.count)}
            />
          ))}
        </List>
      </QuestionCard>
    );
  }

  const rows = series.answered === 0 ? [] : buckets.map((bucket) => ({
    label: bucketName(bucket),
    value: bucket.count,
    tone: bucket.id === FOLDED_ID || bucket.id === "other:" ? ("neutral" as const) : ("stage-1" as const),
  }));
  return (
    <QuestionCard title={series.label} subtitle={subtitle}>
      <ChartFrame height={Math.max(1, rows.length) * 40}>
        {(width) => <HBars label={label} rows={rows} ordered width={width} format={formatCount} tableView="hidden" emptyMessage="No responses yet." />}
      </ChartFrame>
    </QuestionCard>
  );
}
