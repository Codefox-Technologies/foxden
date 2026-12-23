import { sql } from "drizzle-orm";
import { sumByCurrency } from "@/common/money";
import { businessDateString } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { isTestDeal } from "@/modules/test-records/service";
import { countryOf } from "@/modules/data-model/geo";
import { inCountries, ownedBy, ownerList, type Owners } from "./owners";
import { targetProgress, type CurrencyTotal, type TargetProgress } from "./service";

const totals = (rows: Array<{ currency: string; valueCentimes: string | null }>): CurrencyTotal[] =>
  sumByCurrency(rows).map((t) => ({ currency: t.currency, valueCentimes: t.total.toString() }));

/** The open pipeline closing this quarter over what is left of its target. */
export interface Coverage {
  currency: string;
  targetCentimes: string;
  remainingCentimes: string;
  closingCentimes: string;
  /** null once the target is met. */
  pct: number | null;
}

interface StandupPipeline {
  open: CurrencyTotal[];
  /** Under the financial year: first day, and the first day after. */
  quarter: { from: string; to: string };
  closing: CurrencyTotal[];
  /** Empty: no target set for the quarter. */
  coverage: Coverage[];
}

/** For a few reps, their own targets added up, per target currency. Pure. */
function coverageOf(progress: Pick<TargetProgress, "teamByCurrency" | "reps">, owner?: Owners): Coverage[] {
  const owners = ownerList(owner);
  if (owners.length === 0) {
    return progress.teamByCurrency.map((r) => ({
      currency: r.currency,
      targetCentimes: r.targetCentimes,
      remainingCentimes: r.remainingCentimes,
      closingCentimes: r.openPipelineCentimes,
      pct: r.pipelineCoveragePct,
    }));
  }
  const sums = new Map<string, { target: bigint; closed: bigint; open: bigint }>();
  for (const r of progress.reps) {
    if (!r.ownerId || !owners.includes(r.ownerId)) continue;
    const sum = sums.get(r.currency) ?? { target: 0n, closed: 0n, open: 0n };
    sum.target += BigInt(r.targetCentimes);
    sum.closed += BigInt(r.closedCentimes);
    sum.open += BigInt(r.openPipelineCentimes);
    sums.set(r.currency, sum);
  }
  return [...sums].map(([currency, { target, closed, open }]) => {
    const remaining = target - closed;
    return {
      currency,
      targetCentimes: target.toString(),
      remainingCentimes: remaining.toString(),
      closingCentimes: open.toString(),
      // As targetProgress rounds it: a tenth of a percent.
      pct: remaining > 0n ? Number((open * 1000n) / remaining) / 10 : null,
    };
  });
}

export async function standupPipeline(
  db: DbOrTx,
  { ownerId, country }: { ownerId?: Owners; country?: readonly string[] },
  now = new Date(),
): Promise<StandupPipeline> {
  const owners = ownerList(ownerId);
  const where = sql`NOT ${isTestDeal(sql`d.id`)} AND ${ownedBy(sql`d.owner_id`, ownerId)} AND ${inCountries(() => countryOf("deal", "d"), country)}`;
  const [openRows, progress] = await Promise.all([
    // The Overview's open pipeline: open deals in an open stage, by currency.
    db.execute<Record<string, unknown>>(sql`
      SELECT d.currency, SUM(d.value_centimes)::text AS value
      FROM deals d JOIN pipeline_stages s ON s.id = d.stage_id
      WHERE d.status = 'open' AND NOT s.is_won AND NOT s.is_lost AND ${where}
      GROUP BY d.currency`),
    targetProgress(db, { period: "quarter", periodStart: businessDateString(now) }),
  ]);
  const quarter = { from: progress.periodStart, to: progress.periodEnd };
  // targetProgress' closing, read again in the countries: its rows carry no country.
  const closing = country?.length
    ? totals(
        (
          await db.execute<Record<string, unknown>>(sql`
            SELECT d.currency, SUM(d.value_centimes)::text AS value FROM deals d
            WHERE d.status = 'open' AND d.expected_close IS NOT NULL
              AND d.expected_close >= ${quarter.from}::date AND d.expected_close < ${quarter.to}::date AND ${where}
            GROUP BY d.currency`)
        ).map((r) => ({ currency: String(r.currency), valueCentimes: r.value == null ? null : String(r.value) })),
      )
    : totals(progress.closing.filter((r) => owners.length === 0 || (r.ownerId !== null && owners.includes(r.ownerId))));
  return {
    open: totals(openRows.map((r) => ({ currency: String(r.currency), valueCentimes: r.value == null ? null : String(r.value) }))),
    quarter,
    closing,
    coverage: coverageOf(progress, ownerId),
  };
}
