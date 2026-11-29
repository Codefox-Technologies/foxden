export function formatCount(value: number): string {
  return new Intl.NumberFormat("en-GB", { maximumFractionDigits: 1 }).format(value);
}

export function formatPercent(value: number | null): string {
  if (value === null) return "—";
  return new Intl.NumberFormat("en-GB", {
    style: "percent",
    maximumFractionDigits: 1,
  }).format(value);
}

/** "1 answer", "132 answers". */
export function answersLine(count: number): string {
  return `${formatCount(count)} ${count === 1 ? "answer" : "answers"}`;
}

export interface ChartBucket {
  id: string;
  label: string;
  count: number;
  removed?: boolean;
}

export const MAX_CATEGORIES = 6;

/** The id of the row that stands for the options folded away; never an option's id, so it cannot clash with a real "Other". */
export const FOLDED_ID = "folded";

/** What a chart prints for a bucket: its label, marked when a later version of the form removed the option. */
export function bucketName(bucket: Pick<ChartBucket, "label" | "removed">): string {
  return bucket.removed ? `${bucket.label} (removed)` : bucket.label;
}

/**
 * Up to MAX_CATEGORIES rows are drawn as they are. Past that, the top MAX_CATEGORIES - 1 by count stay and the
 * rest fold into one row that names them, so no option's label disappears behind a bare "Other" and a typed-in
 * "Other" answer (its own bucket) stays a separate row.
 */
export function foldCategories(buckets: ChartBucket[]): ChartBucket[] {
  if (buckets.length <= MAX_CATEGORIES) return buckets;
  const kept = new Set([...buckets].sort((a, b) => b.count - a.count).slice(0, MAX_CATEGORIES - 1));
  const folded = buckets.filter((bucket) => !kept.has(bucket));
  return [
    ...buckets.filter((bucket) => kept.has(bucket)),
    {
      id: FOLDED_ID,
      label: `${folded.length} other options: ${folded.map(bucketName).join(", ")}`,
      count: folded.reduce((total, bucket) => total + bucket.count, 0),
    },
  ];
}

/** Each page's title, or its place when it has none. Here, not beside the funnel: the summary page calls it on the
 *  server, and a function exported from a "use client" module cannot be called there. */
export const pageName = (page: { title?: string | null }, index: number) => page.title?.trim() || `Page ${index + 1}`;
