import { sql } from "drizzle-orm";
import { sumByCurrency } from "@/common/money";
import { businessDateString } from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { datedMeetings } from "@/modules/funnel/service";
import { isTestDeal } from "@/modules/test-records/service";
import { outboundCalls } from "./outbound-calls";
import { outreachActivity } from "./outreach";
import { dealsInPeriod } from "./overview-progress";
import { countryOf } from "@/modules/data-model/geo";
import { inCountries, ownedBy, ownerList, type Owners } from "./owners";
import { targetProgress, type CurrencyTotal, type TargetProgress } from "./service";

/**
 * The weekly standup's numbers (Slack: "Total dials; Call connect rate;
 * Emails sent; Net new leads added; Unique prospects contacted; Meetings
 * booked; Meetings held; Qualified opportunities created; New pipeline
 * generated; Total open pipeline; Pipeline expected to close this quarter;
 * Pipeline coverage"). Nothing is counted here: each is read off the function
 * the Overview reads it from, for the same dates and rep, so a number on a
 * dashboard is the Overview's. The connect rate is the `connect_rate` builtin's
 * (`outboundCalls`), which the standup template places in that order.
 *
 * With countries named, each counts the records placed in them by Reports'
 * rule (`data-model/geo.ts`: a call or an email its person's, a meeting its
 * lead's, an opportunity its own, else its company's, else its person's), so a
 * Weekly standup filtered to the UK is the UK's (Corwin). A record that
 * nothing places is Unknown, left out unless Unknown is picked. The coverage
 * keeps the whole target: a target is the team's or a rep's, never a country's.
 */

type Window = { from: Date; to: Date; ownerId?: Owners; country?: readonly string[] };

const totals = (rows: Array<{ currency: string; valueCentimes: string | null }>): CurrencyTotal[] =>
  sumByCurrency(rows).map((t) => ({ currency: t.currency, valueCentimes: t.total.toString() }));

/** What happened in the dates: the Overview's figures for them. */
interface StandupActivity {
  /** Every outbound call, outreach, pipeline and unattributed: the Overview's dials total. */
  dials: number;
  /** Every email sent: the Overview's Emails. */
  emails: number;
  /** Leads whose first touch was outreach in the dates: the Overview's net-new leads processed. */
  netNewLeads: number;
  /** People touched on the channels outreach counts, each once: the Overview's people approached. */
  prospects: number;
  /** Meetings booked in the dates, whenever they sit, every side: the Overview's Meetings booked. */
  booked: number;
  /** Meetings that sat in the dates: the Overview's Meetings sat. */
  held: number;
  /** Opportunities opened in the dates: the Overview's pipeline movement Added. */
  opportunities: number;
  /** Their value, one figure per currency. */
  newPipeline: CurrencyTotal[];
}

export async function standupActivity(db: DbOrTx, { from, to, ownerId, country }: Window, now = new Date()): Promise<StandupActivity> {
  const [calls, outreach, meetings, deals] = await Promise.all([
    outboundCalls(db, { from, to, ownerId, country }),
    outreachActivity(db, { from, to, ownerId, country }, now),
    datedMeetings(db, { from, to, ownerId, country }, now),
    dealsInPeriod(db, { from, to, ownerId, country, mode: "cumulative" }),
  ]);
  const added = deals.deals.filter((d) => d.added);
  return {
    dials: calls.total,
    emails: outreach.channels.emails.total,
    netNewLeads: outreach.netNewLeads,
    prospects: outreach.people.approached,
    booked: outreach.bookings.total,
    held: meetings.counts.sat,
    opportunities: added.length,
    newPipeline: totals(added.map((d) => ({ currency: d.currency, valueCentimes: d.value }))),
  };
}

/** One currency's coverage: the open pipeline closing this quarter over what is left of its target. */
export interface Coverage {
  currency: string;
  targetCentimes: string;
  remainingCentimes: string;
  closingCentimes: string;
  /** Percent; null once the target is met (nothing left to cover). */
  pct: number | null;
}

/** What stands now: the open pipeline, what of it is expected to close this quarter, and that against the quarter's target. */
interface StandupPipeline {
  open: CurrencyTotal[];
  /** The quarter on the business calendar, under the financial year: first day, and the first day after. */
  quarter: { from: string; to: string };
  closing: CurrencyTotal[];
  /** Empty: no target set for the quarter (for the team, or the rep). */
  coverage: Coverage[];
}

/**
 * The quarter's coverage for the team, or for one or a few reps from their own
 * targets added up, per target currency. Pure: `targetProgress` is what it reads.
 */
export function coverageOf(progress: Pick<TargetProgress, "teamByCurrency" | "reps">, owner?: Owners): Coverage[] {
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
    // The Overview's open pipeline (`salesOverview` totals): open deals in an open stage, by currency.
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
