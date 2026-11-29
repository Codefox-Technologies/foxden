"use client";

import { BarChart } from "@/packages/brand/react/Charts";
import { ChartFrame } from "@/packages/brand/react/ChartFrame";
import { fitLabel, niceTicks, plotLayout, textWidth } from "@/packages/brand/react/chart-geometry";
import { HOUSE_LOCALE } from "@/packages/brand/react/locale-defaults";
import type { QuestionSeries } from "@/lib/summary/aggregate";
import { answersLine, formatCount, type ChartBucket } from "./format";
import { QuestionCard } from "./QuestionCard";

function dateBuckets(buckets: ChartBucket[]): ChartBucket[] {
  const dated = buckets
    .map((bucket) => ({ bucket, date: new Date(`${bucket.id}T00:00:00Z`) }))
    .filter((item) => !Number.isNaN(item.date.getTime()));
  if (!dated.length) return buckets;
  const times = dated.map((item) => item.date.getTime());
  const weekly = Math.max(...times) - Math.min(...times) < 90 * 24 * 60 * 60 * 1000;
  const grouped = new Map<string, ChartBucket>();
  for (const { bucket, date } of dated) {
    const start = new Date(date);
    if (weekly) start.setUTCDate(start.getUTCDate() - start.getUTCDay());
    else start.setUTCDate(1);
    const key = start.toISOString().slice(0, 10);
    const label = weekly
      ? `Week of ${new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", timeZone: "UTC" }).format(start)}`
      : new Intl.DateTimeFormat("en-GB", { month: "short", year: "numeric", timeZone: "UTC" }).format(start);
    const current = grouped.get(key);
    grouped.set(key, { id: key, label, count: (current?.count ?? 0) + bucket.count });
  }
  return [...grouped.values()].sort((a, b) => a.id.localeCompare(b.id));
}

const MAX_BINS = 10;
/** Whole-number answers spanning at most this many values get one bar each. */
const MAX_INTEGER_BARS = 20;

/**
 * Numeric buckets as bars that never overlap. Whole numbers get one bar per
 * value when the range is short (empty values included, so the axis is even),
 * else bins of whole widths labelled "1–5", "6–10". Fractional answers keep
 * equal-width bins between the data's own min and max.
 */
export function numberBins(buckets: ChartBucket[]): ChartBucket[] {
  const valued = buckets
    .map((bucket) => ({ bucket, value: Number(bucket.id) }))
    .filter((item) => Number.isFinite(item.value));
  if (!valued.length) return buckets;
  const min = Math.min(...valued.map((item) => item.value));
  const max = Math.max(...valued.map((item) => item.value));
  const total = (test: (value: number) => boolean) => valued.reduce((sum, item) => test(item.value) ? sum + item.bucket.count : sum, 0);

  if (valued.every((item) => Number.isInteger(item.value))) {
    const span = max - min + 1;
    const width = span <= MAX_INTEGER_BARS ? 1 : Math.ceil(span / MAX_BINS);
    return Array.from({ length: Math.ceil(span / width) }, (_, index) => {
      const low = min + index * width;
      const high = low + width - 1;
      return {
        id: `bin-${index}`,
        label: width === 1 ? formatCount(low) : `${formatCount(low)}–${formatCount(high)}`,
        count: total((value) => value >= low && value <= high),
      };
    });
  }

  if (min === max) {
    // Degenerate single-value domain: one bin holding every answer.
    return [{ id: String(min), label: formatCount(min), count: total(() => true) }];
  }
  const binCount = Math.min(MAX_BINS, valued.length);
  const width = (max - min) / binCount;
  const bins = Array.from({ length: binCount }, (_, index) => ({
    id: `bin-${index}`,
    label: `${formatCount(min + index * width)}–${formatCount(min + (index + 1) * width)}`,
    count: 0,
  }));
  for (const { bucket, value } of valued) {
    bins[Math.min(binCount - 1, Math.floor((value - min) / width))].count += bucket.count;
  }
  return bins;
}

const HEIGHT = 240;
/** Narrowest slot that still gets its own label: a 1 to 20 scale's "10" fits in about 24px. */
const MIN_LABEL_SLOT = 24;
const compact = new Intl.NumberFormat(HOUSE_LOCALE, { notation: "compact", maximumFractionDigits: 1 });

/**
 * The x-axis labels, drawn here because the brand BarChart names at most one bar per 48px and has
 * no prop to change that, so a 1 to 10 scale lost every other value. Same geometry as its plot
 * (plotLayout with this chart's tick labels, one series, no direct labels); its own category
 * labels are hidden by the wrapper's class. Sits on the plot's 4px scroll padding.
 */
function AxisLabels({ labels, counts, width }: { labels: string[]; counts: number[]; width: number }) {
  const ticks = niceTicks(Math.max(0, ...counts), 4, true);
  const { width: plotWidth, left, right, bottom } = plotLayout(width, HEIGHT, [], ticks.map((t) => compact.format(t)));
  const slot = (right - left) / Math.max(1, labels.length);
  const stride = Math.max(1, Math.ceil(Math.max(MIN_LABEL_SLOT, ...labels.map((label) => textWidth(label) + 6)) / slot));
  return (
    <svg aria-hidden="true" data-histogram-axis="" className="pointer-events-none absolute left-1 top-1 overflow-visible" width={plotWidth} height={HEIGHT}>
      {labels.map((label, i) => i % stride === 0 && (
        <text key={i} className="fx-chart-axis" style={{ fontSize: 12 }} x={left + slot * (i + 0.5)} y={bottom + 24} textAnchor="middle">
          <title>{label}</title>{fitLabel(label, Math.max(slot * stride - 4, MIN_LABEL_SLOT))}
        </text>
      ))}
    </svg>
  );
}

export function Histogram({ series }: { series: QuestionSeries }) {
  const buckets = series.answered === 0 ? [] : series.type === "date" ? dateBuckets(series.buckets) : numberBins(series.buckets);
  return (
    <QuestionCard
      title={series.label}
      subtitle={answersLine(series.answered)}
      footer={series.numeric && series.type !== "date"
        ? `Mean ${formatCount(series.numeric.mean)} · Median ${formatCount(series.numeric.median)} · Range ${formatCount(series.numeric.min)} to ${formatCount(series.numeric.max)}`
        : undefined}
    >
      <ChartFrame height={HEIGHT}>
        {(width) => (
          <div className="relative [&_.fx-chart-axis>text]:hidden">
            <BarChart
              label={`Histogram showing ${series.label}`}
              categories={buckets.map((bucket) => bucket.label)}
              series={[{ label: "Responses", values: buckets.map((bucket) => bucket.count), series: 1 }]}
              width={width}
              height={HEIGHT}
              format={formatCount}
              tableView="hidden"
              emptyMessage="No responses yet."
            />
            {buckets.length > 0 && <AxisLabels labels={buckets.map((bucket) => bucket.label)} counts={buckets.map((bucket) => bucket.count)} width={width} />}
          </div>
        )}
      </ChartFrame>
    </QuestionCard>
  );
}
