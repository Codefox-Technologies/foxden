import type { TargetAttainment } from "@/modules/reporting/service";

/**
 * Ascending attainment, a rep with no target last. Then name, owner id and currency: each page is a new
 * query with no ORDER BY, so a tie left as it came could repeat a rep on page 2. (Infinity - Infinity is
 * NaN, which is falsy, so two reps with no attainment fall through to the name.)
 */
export function byAttainment(a: TargetAttainment, b: TargetAttainment): number {
  return (
    (a.attainmentPct ?? Number.POSITIVE_INFINITY) - (b.attainmentPct ?? Number.POSITIVE_INFINITY) ||
    (a.name ?? "").localeCompare(b.name ?? "") ||
    (a.ownerId ?? "").localeCompare(b.ownerId ?? "") ||
    a.currency.localeCompare(b.currency)
  );
}

/**
 * `periodEnd` is exclusive, the next period's first day. Kept a plain YYYY-MM-DD: a Date would print the
 * day before west of UTC.
 */
export function lastDayOf(periodEnd: string): string {
  return new Date(Date.parse(periodEnd) - 86_400_000).toISOString().slice(0, 10);
}
