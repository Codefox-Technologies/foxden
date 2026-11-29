import type { TargetAttainment } from "@/modules/reporting/service";

/**
 * How the dashboard reads target attainment. Its own module so it is testable
 * without rendering the page, the same reason as deals/sort.ts.
 *
 * A team or a rep can hold a target in each currency it sells in, and nothing
 * converts between them, so every figure here is per currency. With one target
 * each reads exactly as it did before there could be two.
 */

/** The coverage bands, in percent: on track at or above `onTrack`, at risk at or above `atRisk` (`coverage_bands`). */
export interface CoverageBands {
  atRisk: number;
  onTrack: number;
}

/** How likely one team target is to be met this period, read against the instance's coverage bands (Anselm). */
export function teamLikelihood(team: readonly TargetAttainment[], bands: CoverageBands) {
  return team.map((t) => {
    const { label, tone } =
      (t.attainmentPct ?? 0) >= 100
        ? { label: "Target met", tone: "good" as const }
        : (t.pipelineCoveragePct ?? 0) >= bands.onTrack
          ? { label: "On track: pipeline covers the gap", tone: "good" as const }
          : (t.pipelineCoveragePct ?? 0) >= bands.atRisk
            ? { label: "At risk: thin coverage", tone: "warning" as const }
            : { label: "Off track: insufficient pipeline", tone: "serious" as const };
    // The currency is named only when there is another line to tell it from.
    return { currency: t.currency, tone, label: team.length > 1 ? `${t.currency}: ${label}` : label };
  });
}

/**
 * Rep rows, ascending attainment: the reps who need help are the reason to open
 * the table, and they arrived in whatever order the query returned. A rep with
 * no target sorts last — there is nothing to be behind on.
 *
 * Then name, owner id and currency: the page is sliced on a second request whose
 * query has no ORDER BY, and on a fresh period every rep is tied at exactly 0%.
 * A tie left in arrival order is free to come back rearranged and repeat a rep
 * on page 2 — and a rep with a target in two currencies has two rows that tie on
 * everything but the currency. (Infinity - Infinity is NaN, which is falsy, so
 * two reps with no attainment fall through to the name as well.)
 */
export function byAttainment(a: TargetAttainment, b: TargetAttainment): number {
  return (
    (a.attainmentPct ?? Number.POSITIVE_INFINITY) - (b.attainmentPct ?? Number.POSITIVE_INFINITY) ||
    (a.name ?? "").localeCompare(b.name ?? "") ||
    (a.ownerId ?? "").localeCompare(b.ownerId ?? "") ||
    a.currency.localeCompare(b.currency)
  );
}

/** The reps with a target in more than one currency, whose rows have to say which. */
export function repsWithSeveralTargets(reps: readonly TargetAttainment[]): Set<string | null> {
  const seen = new Set<string | null>();
  const several = new Set<string | null>();
  for (const r of reps) (seen.has(r.ownerId) ? several : seen).add(r.ownerId);
  return several;
}

/**
 * The last day a target period covers, for the heading. `periodEnd` is the
 * query's exclusive bound — the next period's first day — so a financial year
 * starting in April read "year to 2027-04-01", a day the year does not
 * include. Kept a plain YYYY-MM-DD, which `formatDate` prints as that calendar
 * day in every zone; a Date would print the day before west of UTC.
 */
export function lastDayOf(periodEnd: string): string {
  return new Date(Date.parse(periodEnd) - 86_400_000).toISOString().slice(0, 10);
}
