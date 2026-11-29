import { lostFromStageId, overviewDrill } from "./overview-drill";
import { sentEmailsCte } from "./sent-emails";
import { stageParts, type LeadProgressGroup } from "@/modules/leads/progression";
import type { LeadProgressStage } from "@/modules/leads/progression-stages";
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { datedMeetings } from "@/modules/funnel/service";
import { isTestDeal } from "@/modules/test-records/service";
import { LEAD_INVENTORY_STAGES, type LeadInventoryGroup } from "@/modules/leads/inventory";
import { outboundCalls } from "./outbound-calls";
import { bookingSplit, meetingBookings, netNewLeads, outreachActivity } from "./outreach";
import { dealsInPeriod, leadsInPeriod, movement, type CountMode } from "./overview-progress";
import { getSettings } from "@/modules/settings/registry";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { allSteps } from "@/modules/milestones/pipeline-steps";
import { isPaperStep } from "@/modules/milestones/steps";
import { allPaperKinds } from "@/modules/paper/kinds";

type Window = { from: Date; to: Date };

/** Integer cents throughout, rounded once per amount, including very large deals. */
export function percentOf(value: string, percent: number): string {
  return ((BigInt(value) * BigInt(percent) + 50n) / 100n).toString();
}

interface SalesValue {
  currency: string;
  total: string;
  weighted: string;
  /** Null while the instance has no expected_commission_pct. */
  commission: string | null;
}

interface SalesStage {
  id: string;
  name: string;
  slug: string;
  probability: number | null;
  count: number;
  values: Array<Pick<SalesValue, "currency" | "total" | "weighted">>;
  /** Opportunities that reached the stage in the period (cumulative), or ended the period there (distinct). */
  inPeriod: number;
}

/**
 * Period activity and current open pipeline deliberately have separate clocks.
 * Calls use their rep, email its recorded sender, meetings their lead owner,
 * and deals their current owner. Automated mail without a sender stays team-only.
 * Stage counts in the period follow `mode` (`overview-progress.ts`): leads per
 * lead, opportunities per opportunity, however many people converted into one.
 *
 * Meetings are counted by the day they sit (`datedMeetings`, Bastian),
 * over `meetingWindow` when one is given: the whole range a preset names, this
 * week's or this month's meetings still to come included, where everything
 * else runs to now. Beside each figure, the same working days before:
 * `previous`, up to the same point as now, for the outcomes (sat, no-shows,
 * show rate), so a week half gone is not set against a whole one; and
 * `meetingPrevious`, all of it, for the meetings to sit, which are a plan
 * either way. The meetings booked in the dates, wherever they sit, are
 * outreach's `booked`.
 */
export async function salesOverview(db: DbOrTx, input: { from: Date; to: Date; ownerId?: string; mode?: CountMode; meetingWindow?: Window; previous?: Window; meetingPrevious?: Window }, now = new Date()) {
  const { ownerId, from, to } = input;
  const mode = input.mode ?? "cumulative";
  const fromIso = from.toISOString();
  const toIso = to.toISOString();
  const dated = input.meetingWindow ?? { from, to };
  const [calls, outreach, meetings, emailRows, pipelineRows, lossRows, leads, opportunities, paper, before, beforeWhole, bookedBefore, netNewBefore, { expectedCommissionPct }] = await Promise.all([
    outboundCalls(db, input),
    outreachActivity(db, { from, to, ownerId }, now),
    datedMeetings(db, { ...dated, ownerId }, now),
    db.execute<Record<string, unknown>>(sql`
      ${sentEmailsCte(fromIso,toIso)}
      SELECT COUNT(DISTINCT id) FILTER (WHERE sender IS NULL)::int AS no_sender
      FROM sent WHERE ${ownerId ? sql`sender = ${ownerId}` : sql`TRUE`}`),
    db.execute<Record<string, unknown>>(sql`
      SELECT p.id AS pipeline_id, p.name AS pipeline_name, p.slug AS pipeline_slug, s.id, s.name, s.slug, s.probability,
        s.is_won, s.is_lost, d.currency,
        COUNT(d.id) FILTER (WHERE d.status = 'open')::int AS open_count,
        COALESCE(SUM(d.value_centimes) FILTER (WHERE d.status = 'open'), 0)::text AS open_value,
        COALESCE(SUM(FLOOR((d.value_centimes::numeric * s.probability + 50) / 100)) FILTER (WHERE d.status = 'open'), 0)::text AS weighted_value,
        COUNT(d.id) FILTER (WHERE d.status = 'won')::int AS won_count,
        COUNT(d.id) FILTER (WHERE d.status = 'lost')::int AS lost_count,
        COALESCE(SUM(d.value_centimes) FILTER (WHERE d.status = 'won'), 0)::text AS won_value,
        COALESCE(SUM(d.value_centimes) FILTER (WHERE d.status = 'lost'), 0)::text AS lost_value
      FROM pipelines p JOIN pipeline_stages s ON s.pipeline_id = p.id
      LEFT JOIN deals d ON d.stage_id = s.id AND NOT ${isTestDeal(sql`d.id`)}
        AND ${ownerId ? sql`d.owner_id = ${ownerId}` : sql`TRUE`}
        AND (d.status = 'open' OR (COALESCE(d.won_at, d.lost_at) >= ${fromIso}::timestamptz
          AND COALESCE(d.won_at, d.lost_at) < ${toIso}::timestamptz))
      GROUP BY p.id, s.id, d.currency ORDER BY p.position, p.name, s.position, s.name, d.currency`),
    db.execute<Record<string, unknown>>(sql`
      SELECT d.pipeline_id, prior.name AS stage_name, COUNT(*)::int AS count
      FROM deals d
      -- The stage each fell off from, as the Fell off drill names it.
      LEFT JOIN pipeline_stages prior ON prior.id = ${lostFromStageId(sql`d.id`)}
      WHERE d.status = 'lost' AND d.lost_at >= ${fromIso}::timestamptz AND d.lost_at < ${toIso}::timestamptz
        AND NOT ${isTestDeal(sql`d.id`)} AND ${ownerId ? sql`d.owner_id = ${ownerId}` : sql`TRUE`}
      GROUP BY d.pipeline_id, prior.id ORDER BY prior.position NULLS LAST`),
    leadsInPeriod(db, { ...input, mode }),
    dealsInPeriod(db, { ...input, mode }),
    // The paper line: each step a document writes that a pipeline lists (an NDA's sent and signed, DEAL-01).
    paperLine(db, input),
    // The stretch before, read beside the rest rather than after it.
    input.previous ? datedMeetings(db, { ...input.previous, ownerId }, now) : null,
    input.previous && input.meetingPrevious ? datedMeetings(db, { ...input.meetingPrevious, ownerId }, now) : null,
    input.previous ? meetingBookings(db, { ...input.previous, ownerId }).then(bookingSplit) : null,
    input.previous ? netNewLeads(db, { ...input.previous, ownerId }) : null,
    // The expected commission is the instance's (expected_commission_pct; Anselm).
    getSettings(db),
  ]);
  const pipelines = new Map<string, { id: string; name: string; slug: string; stages: SalesStage[]; won: number; lost: number; wonValues: Array<{ currency: string; value: string }>; lostValues: Array<{ currency: string; value: string }>; losses: Array<{ stage: string | null; count: number }>; added: number; moved: number }>();
  const totals = new Map<string, SalesValue>();
  let unweighted = 0;
  for (const row of pipelineRows) {
    const id = String(row.pipeline_id);
    if (!pipelines.has(id)) pipelines.set(id, { id, name: String(row.pipeline_name), slug: String(row.pipeline_slug), stages: [], won: 0, lost: 0, wonValues: [], lostValues: [], losses: [], added: 0, moved: 0 });
    const pipeline = pipelines.get(id)!;
    pipeline.won += Number(row.won_count);
    pipeline.lost += Number(row.lost_count);
    if (row.currency && Number(row.won_count)) pipeline.wonValues.push({ currency: String(row.currency), value: String(row.won_value) });
    if (row.currency && Number(row.lost_count)) pipeline.lostValues.push({ currency: String(row.currency), value: String(row.lost_value) });
    if (row.is_won || row.is_lost) continue;
    let stage = pipeline.stages.find((s) => s.id === row.id);
    if (!stage) {
      stage = { id: String(row.id), name: String(row.name), slug: String(row.slug), probability: row.probability == null ? null : Number(row.probability), count: 0, values: [], inPeriod: 0 };
      pipeline.stages.push(stage);
    }
    stage.count += Number(row.open_count);
    if (stage.probability === null) unweighted += Number(row.open_count);
    if (!row.currency) continue;
    const currency = String(row.currency);
    const value = { currency, total: String(row.open_value), weighted: String(row.weighted_value) };
    stage.values.push(value);
    const sum = totals.get(currency) ?? { currency, total: "0", weighted: "0", commission: "0" };
    sum.total = (BigInt(sum.total) + BigInt(value.total)).toString();
    sum.weighted = (BigInt(sum.weighted) + BigInt(value.weighted)).toString();
    totals.set(currency, sum);
  }
  for (const value of totals.values()) value.commission = expectedCommissionPct === null ? null : percentOf(value.weighted, expectedCommissionPct);
  for (const row of lossRows) pipelines.get(String(row.pipeline_id))?.losses.push({ stage: row.stage_name == null ? null : String(row.stage_name), count: Number(row.count) });
  for (const deal of opportunities.deals) {
    const pipeline = pipelines.get(deal.pipelineId);
    if (!pipeline) continue;
    const moved = movement(deal, mode);
    pipeline.added += moved.added ? 1 : 0;
    pipeline.moved += moved.moved;
    for (const stage of pipeline.stages) if (deal.stages.has(stage.id)) stage.inPeriod += 1;
  }
  const inventory = new Map<string, LeadInventoryGroup & { sourceLabel: string | null }>();
  const progress = new Map<string, LeadProgressGroup & { sourceLabel: string | null }>();
  const toDate = new Map<string, LeadProgressGroup & { sourceLabel: string | null }>();
  const add = (groups: typeof progress, lead: (typeof leads)[number], steps: ReadonlyMap<string, Date>) => {
    if (!steps.size) return;
    const { stage, source, region, sourceLabel } = lead;
    const reached = [...steps.keys()] as LeadProgressStage[];
    const key = JSON.stringify([stage, source, region, reached]);
    const prior = groups.get(key);
    if (prior) prior.count += 1;
    else groups.set(key, { stage, source, region, count: 1, sourceLabel, reached });
  };
  let convertedPeople = 0;
  for (const lead of leads) {
    const { stage, source, region, sourceLabel } = lead;
    add(progress, lead, lead.steps);
    add(toDate, lead, lead.toDate);
    // Converted now counts opportunities, as it does to date and in the dates.
    if (stage === STAGE_KEY.converted) convertedPeople += 1;
    if (stage === STAGE_KEY.converted && !lead.countsConverted) continue;
    const key = JSON.stringify([stage, source, region]);
    const current = inventory.get(key);
    if (current) current.count += 1;
    else inventory.set(key, { stage, source, region, count: 1, sourceLabel });
  }
  // The same for the stretch before, counted the same way, beside each figure
  // (Bastian: "compare the same period"); null when no `previous` is asked for.
  const span = (w: Window) => ({ from: w.from.toISOString(), to: w.to.toISOString() });
  const previousMeetings = before && input.previous ? {
    period: span(input.previous), ...before.counts,
    toSitPeriod: span(input.meetingPrevious ?? input.previous), meetingsToSit: (beforeWhole ?? before).counts.meetingsToSit,
  } : null;
  // The booking rates are outreach's: bookings from outreach over outreach dials (Bastian).
  const booked = outreach.booked;
  const mail = outreach.channels.emails;
  return {
    period: { from: fromIso, to: toIso }, ownerId: ownerId ?? null, mode,
    // Outreach calls; `total`, `toPipeline` and `unattributed` keep every dial in view (outbound-calls.ts).
    calls,
    // Every email sent, split the same way; `noSender`: sent with no recorded sender, in the team's total only.
    emails: { sent: mail.total, outreach: mail.outreach, toPipeline: mail.toPipeline, unattributed: mail.unattributed, noSender: Number(emailRows[0]?.no_sender ?? 0) },
    // Every channel split by side, outreach attempts on the counted channels, people approached, per day and week, bookings from outreach.
    outreach,
    // The meetings dated in `meetingWindow`, each once: to sit, and of those sat, missed (did not happen),
    // not recorded and upcoming, with the show rate out of the ones with an outcome.
    meetings: { period: { from: dated.from.toISOString(), to: dated.to.toISOString() }, ...meetings.counts },
    unrecordedMeetings: meetings.lists.not_recorded,
    // Outreach's Meetings booked, by side, for the stretch before, up to the same point as now.
    previousBookings: bookedBefore && input.previous ? { period: span(input.previous), ...bookedBefore } : null,
    // Outreach's net-new leads processed for the stretch before, up to the same point as now.
    previousNetNewLeads: netNewBefore && input.previous ? { period: span(input.previous), count: netNewBefore.length } : null,
    previousMeetings,
    // Leads with a step in the period, each at the stages `mode` counts it at.
    leadProgress: { groups: [...progress.values()], total: [...progress.values()].reduce((sum, group) => sum + group.count, 0) },
    // Every lead at every stage it has reached to date (the dates do not apply), and where each stands now.
    // `convertedPeople`: the people converted now, of whom only the first into each opportunity counts.
    // `parts`: per stage, where the leads that reached it are now (`stagePart`), summing to its count (Bastian).
    leadsToDate: { groups: [...toDate.values()], total: leads.length, since: firstLeadAt(leads), convertedPeople,
      parts: Object.fromEntries(LEAD_INVENTORY_STAGES.map((stage) => [stage, Object.fromEntries(stageParts([...toDate.values()], {}, stage))])) },
    leadInventory: { groups: [...inventory.values()], total: leads.length },
    // Activity ratios, not attributed conversions. Never cap a real ratio to 100%.
    bookingRates: { booked, perCall: calls.made ? booked / calls.made : null, perConnection: calls.connected ? booked / calls.connected : null },
    pipelines: [...pipelines.values()], totals: [...totals.values()], unweighted,
    paper,
    commissionPct: expectedCommissionPct,
  };
}

export type SalesOverview = Awaited<ReturnType<typeof salesOverview>>;

/** The Overview's paper line: each paper step the pipelines list, once, in their order, with how many in the dates. */
async function paperLine(db: DbOrTx, input: { from: Date; to: Date; ownerId?: string }) {
  const kinds = (await allPaperKinds(db)).map((k) => k.key);
  const steps = [...new Map((await allSteps(db)).filter((s) => isPaperStep(s.key, kinds)).map((s) => [s.key, s.label]))];
  return Promise.all(
    steps.map(async ([step, label]) => ({ step, label, count: (await overviewDrill(db, { ...input, metric: "paper", stage: step, limit: 1 })).total })),
  );
}

/** When the first real lead in view was captured, as an ISO instant (null with none). */
function firstLeadAt(leads: ReadonlyArray<{ toDate: ReadonlyMap<string, Date> }>): string | null {
  const first = Math.min(...leads.flatMap((lead) => [...lead.toDate.values()].map(Number)));
  return Number.isFinite(first) ? new Date(first).toISOString() : null;
}
