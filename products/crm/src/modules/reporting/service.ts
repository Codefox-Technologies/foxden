import { and, desc, eq, inArray, sql as dsql, type SQL } from "drizzle-orm";
import { newId } from "@/common/ids";
import { sumByCurrency } from "@/common/money";
import { normalizeEmail } from "@/common/normalize";
import { businessTimeZone, features } from "@/config/env";
import {
  businessDateString,
  businessDayBounds,
  businessDaysAgo,
  businessWeekStart,
  parseBusinessInstant,
} from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { contacts, forecastSnapshots, webhookDeliveries } from "@/db/schema";
import { optionList } from "@/modules/settings/option-lists";
import { normalizeArcticMeeting } from "@/modules/capture/arctic-webhook";
import { type RecallMeeting } from "@/modules/capture/validation";
import { getSettings } from "@/modules/settings/registry";
import { configuredStageLabel } from "@/modules/leads/stage-labels";
import { leadSourceKey } from "@/modules/leads/repository";
import { closingStageName } from "@/modules/pipelines/service";
import { normalizePeriodStart } from "@/modules/targets/service";
import { arcticDisplayUrl } from "@/lib/arctic-display";
import { isCallLine, type CallLine } from "@/modules/calls/lines";
import { deriveCallProcessing, type CallProcessing } from "@/modules/calls/status";
import { isTestContact, isTestDeal, isTestLead, touchesTestRecord } from "@/modules/test-records/service";
import { meetingKey } from "@/modules/meetings/rules";
import { ReportError } from "./errors";
import { weekTrunc } from "./week-sql";
import { leadMeetings, leadsInPeriod } from "./overview-progress";
import { connectedCall, outboundCalls, type OutboundCalls } from "./outbound-calls";
import { outreachBookings } from "./outreach";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { stageSql } from "@/modules/leads/stage-sql";

/**
 * Reporting queries. All read-only, plain SQL. Test records are left out of
 * every one of them (Bastian's PRD, section 5 rule 7), through the predicates in
 * modules/test-records: a deal, a lead, a person, or a call or event about one.
 */

/**
 * Money split by the currency it was billed in. Deals are USD or AED and there is
 * no rate to convert between them, so every reporting total stays per-currency —
 * the rule `myWeek` and the partners list already follow. Largest first; an empty
 * array means zero.
 */
export interface CurrencyTotal {
  currency: string;
  valueCentimes: string;
}

/** Fold `(…, currency, <valueKey>)` rows into per-currency totals, largest first. */
function byCurrency(rows: Array<Record<string, unknown>>, valueKey: string): CurrencyTotal[] {
  return sumByCurrency(
    rows.map((r) => ({
      // A LEFT JOIN miss arrives with a null currency and a zero value; sumByCurrency
      // drops zeros, so it never becomes a currency of its own.
      currency: String(r.currency ?? ""),
      valueCentimes: String(r[valueKey]),
    })),
  ).map((t) => ({ currency: t.currency, valueCentimes: t.total.toString() }));
}

/**
 * Group rows by a key column, first-seen order preserved. Splitting an aggregate
 * by currency multiplies its rows; the callers fold them back to one entry each.
 */
function groupRows(
  rows: Array<Record<string, unknown>>,
  key: string,
): Array<Array<Record<string, unknown>>> {
  const groups = new Map<string, Array<Record<string, unknown>>>();
  for (const r of rows) {
    const k = String(r[key]);
    const g = groups.get(k);
    if (g) g.push(r);
    else groups.set(k, [r]);
  }
  return [...groups.values()];
}

/**
 * A report's window, [from, to), on the business clock.
 *
 * Every period starts at midnight where the business is (Bastian's PRD of
 * section 8 item 13): `periodDays` back is midnight that many days
 * before today, running to now, so leads_funnel, funnel_for_pipeline, the
 * Reports period and the dashboard count the same window as lead_decisions and
 * the Calls tab. Two business dates (YYYY-MM-DD) win over `periodDays`: `from`
 * is that day's midnight, and `to` is inclusive, so the window runs to the
 * midnight after it. Either alone keeps the other end: `from` alone runs to
 * now, `to` alone starts `periodDays` before it.
 */
export function reportWindow(
  opts: { periodDays?: number; from?: string; to?: string },
  now: Date = new Date(),
): { from: Date; to: Date } {
  const day = (name: "from" | "to", value: string) => {
    const at = parseBusinessInstant(value, "start");
    if (!at || !/^\d{4}-\d{2}-\d{2}$/.test(value.trim())) {
      throw new ReportError(`${name} must be a real date written YYYY-MM-DD, such as 2026-09-01.`);
    }
    return at;
  };
  const to = opts.to ? businessDayBounds(day("to", opts.to)).end : now;
  // The last instant inside the window names its business day; for "now" that is today.
  const from = opts.from ? day("from", opts.from) : businessDaysAgo(opts.periodDays ?? 90, new Date(to.getTime() - 1));
  if (from >= to) throw new ReportError(`from (${opts.from}) must be on or before to (${opts.to ?? "today"}).`);
  return { from, to };
}

/** Days back from business midnight, or a window from {@link reportWindow}, as one [from, to). */
function asWindow(period: number | { from: Date; to: Date }, now?: Date): { from: Date; to: Date } {
  return typeof period === "number" ? reportWindow({ periodDays: period }, now) : period;
}

export interface FunnelStage {
  stageId: string;
  stageName: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
  /**
   * OPEN deals sitting in the stage right now. A live snapshot: `periodDays`
   * does not narrow it. A won or lost deal is not open, so a closing stage
   * reads 0; counting every deal there showed Closed Lost with "1 open" on
   * Reports (Bastian's PRD, section 8 item 14).
   */
  openCount: number;
  /** Deal value in the stage, per currency. Same live basis as {@link openCount}. */
  values: CurrencyTotal[];
  /**
   * Deals that entered the stage within `periodDays` — the only figure here the
   * period switcher moves. A funnel card that shows nothing else is inert under
   * a control that visibly drives every tile above it.
   */
  enteredInPeriod: number;
}

export async function funnelForPipeline(
  db: DbOrTx,
  pipelineSlug: string,
  periodDays = 90,
  /** A dashboard's period as instants; when given, "entered" counts within it instead of the last periodDays from business midnight. */
  window?: { from: Date; to: Date },
): Promise<FunnelStage[]> {
  const entered = window
    ? dsql`ae.occurred_at >= ${window.from.toISOString()}::timestamptz AND ae.occurred_at < ${window.to.toISOString()}::timestamptz`
    : dsql`ae.occurred_at >= ${reportWindow({ periodDays }).from.toISOString()}::timestamptz`;
  const rows = await db.execute(dsql`
    SELECT
      ps.id AS stage_id,
      ps.name AS stage_name,
      ps.position,
      ps.is_won,
      ps.is_lost,
      d.currency,
      COUNT(d.id) FILTER (WHERE d.status = 'open')::int AS open_count,
      COALESCE(SUM(d.value_centimes) FILTER (WHERE d.status = 'open'), 0)::text AS total_value,
      (
        SELECT COUNT(DISTINCT ae.deal_id)::int FROM analytics_events ae
        WHERE ae.stage_id = ps.id
          AND ae.event_type IN ('deal_stage_changed', 'deal_created')
          AND ${entered}
          AND NOT ${isTestDeal(dsql`ae.deal_id`)}
      ) AS entered_in_period
    FROM pipeline_stages ps
    JOIN pipelines p ON p.id = ps.pipeline_id
    LEFT JOIN deals d ON d.stage_id = ps.id AND NOT ${isTestDeal(dsql`d.id`)}
    WHERE p.slug = ${pipelineSlug}
    GROUP BY ps.id, ps.name, ps.position, ps.is_won, ps.is_lost, d.currency
    ORDER BY ps.position
  `);
  return groupRows(rows as unknown as Array<Record<string, unknown>>, "stage_id").map((g) => {
    const r = g[0]!;
    return {
      stageId: r.stage_id as string,
      stageName: r.stage_name as string,
      position: Number(r.position),
      isWon: Boolean(r.is_won),
      isLost: Boolean(r.is_lost),
      openCount: g.reduce((acc, x) => acc + Number(x.open_count), 0),
      values: byCurrency(g, "total_value"),
      enteredInPeriod: Number(r.entered_in_period),
    };
  });
}

export interface PipelineStageRow {
  stageSlug: string;
  stageName: string;
  position: number;
  probability: number | null;
  openCount: number;
  /** Open deal value in the stage, per currency. */
  values: CurrencyTotal[];
  /** Open value x stage probability, per currency. */
  weightedValues: CurrencyTotal[];
}

export interface PipelineByStage {
  stages: PipelineStageRow[];
  /** Total Open Pipeline (brief §4): SUM(open deal value) over non-terminal stages, per currency. */
  totalOpen: CurrencyTotal[];
  /** Standard Weighted Pipeline (brief §5): SUM(open deal value x stage probability), per currency. */
  totalWeighted: CurrencyTotal[];
}

/**
 * Open-pipeline breakdown by stage (brief §3-§5). Only non-terminal stages; only
 * open-status deals. Weighted value uses the fixed `pipeline_stages.probability`
 * (a NULL probability contributes 0 to weighted but still counts toward open).
 */
export async function pipelineByStage(
  db: DbOrTx,
  pipelineSlug: string,
): Promise<PipelineByStage> {
  const rows = await db.execute(dsql`
    SELECT
      ps.slug AS stage_slug,
      ps.name AS stage_name,
      ps.position,
      ps.probability,
      d.currency,
      COUNT(d.id) FILTER (WHERE d.status = 'open')::int AS open_count,
      COALESCE(SUM(d.value_centimes) FILTER (WHERE d.status = 'open'), 0)::text AS open_value,
      COALESCE(
        SUM((d.value_centimes * ps.probability) / 100)
          FILTER (WHERE d.status = 'open' AND ps.probability IS NOT NULL),
        0
      )::text AS weighted_value
    FROM pipeline_stages ps
    JOIN pipelines p ON p.id = ps.pipeline_id
    LEFT JOIN deals d ON d.stage_id = ps.id AND NOT ${isTestDeal(dsql`d.id`)}
    WHERE p.slug = ${pipelineSlug}
      AND ps.is_won = false
      AND ps.is_lost = false
    GROUP BY ps.id, ps.slug, ps.name, ps.position, ps.probability, d.currency
    ORDER BY ps.position
  `);
  const all = rows as unknown as Array<Record<string, unknown>>;
  const stages = groupRows(all, "stage_slug").map((g) => {
    const r = g[0]!;
    return {
      stageSlug: r.stage_slug as string,
      stageName: r.stage_name as string,
      position: Number(r.position),
      probability: r.probability === null ? null : Number(r.probability),
      openCount: g.reduce((acc, x) => acc + Number(x.open_count), 0),
      values: byCurrency(g, "open_value"),
      weightedValues: byCurrency(g, "weighted_value"),
    };
  });
  return {
    stages,
    totalOpen: byCurrency(all, "open_value"),
    totalWeighted: byCurrency(all, "weighted_value"),
  };
}

export interface RevenueKpis {
  /** Closed Revenue (brief §16): SUM(won value) by actual won date in the window, per currency. */
  closedRevenue: CurrencyTotal[];
  wonCount: number;
  lostCount: number;
  /** Win Rate (brief §19): won / (won + lost) x 100, one decimal; null if none decided. */
  winRatePct: number | null;
  /** Average Deal Size (brief §20), per currency: that currency's closed revenue / its own won count. */
  avgDealSize: CurrencyTotal[];
}

/**
 * Only the deals on one pipeline, by its slug (REP-03: a dashboard's
 * pipeline filter); every pipeline when none is named.
 */
function onPipeline(pipelineId: SQL, slug: string | undefined): SQL {
  return slug ? dsql`AND ${pipelineId} IN (SELECT id FROM pipelines WHERE slug = ${slug})` : dsql``;
}

/**
 * Closed-revenue KPIs over a window (brief §16, §19, §20). Won/lost are dated by
 * their actual close timestamp (won_at / lost_at), not creation.
 */
export async function revenueKpis(
  db: DbOrTx,
  window: { from: Date; to: Date },
  opts: { pipeline?: string } = {},
): Promise<RevenueKpis> {
  const from = window.from.toISOString();
  const to = window.to.toISOString();
  const rows = await db.execute(dsql`
    SELECT
      currency,
      COALESCE(SUM(value_centimes) FILTER (
        WHERE status = 'won' AND won_at >= ${from}::timestamptz AND won_at < ${to}::timestamptz
      ), 0)::text AS closed_revenue,
      COUNT(*) FILTER (
        WHERE status = 'won' AND won_at >= ${from}::timestamptz AND won_at < ${to}::timestamptz
      )::int AS won_count,
      COUNT(*) FILTER (
        WHERE status = 'lost' AND lost_at >= ${from}::timestamptz AND lost_at < ${to}::timestamptz
      )::int AS lost_count
    FROM deals
    WHERE NOT ${isTestDeal(dsql`deals.id`)} ${onPipeline(dsql`deals.pipeline_id`, opts.pipeline)}
    GROUP BY currency
  `);
  const all = rows as unknown as Array<Record<string, unknown>>;
  const closedRevenue = byCurrency(all, "closed_revenue");
  // Win rate is a count ratio, so it spans currencies safely; the average deal
  // size is money and only ever divides a currency by its own won count.
  const wonPerCurrency = new Map(all.map((r) => [String(r.currency), Number(r.won_count)]));
  const wonCount = all.reduce((acc, r) => acc + Number(r.won_count), 0);
  const lostCount = all.reduce((acc, r) => acc + Number(r.lost_count), 0);
  const decided = wonCount + lostCount;
  return {
    closedRevenue,
    wonCount,
    lostCount,
    winRatePct: decided > 0 ? Math.round((wonCount / decided) * 1000) / 10 : null,
    avgDealSize: closedRevenue.flatMap((c) => {
      const won = wonPerCurrency.get(c.currency) ?? 0;
      return won > 0
        ? [{ currency: c.currency, valueCentimes: (BigInt(c.valueCentimes) / BigInt(won)).toString() }]
        : [];
    }),
  };
}

export interface FunnelStageMetric {
  key: string;
  label: string;
  count: number;
  /** Conversion from the previous stage (null for the first stage). */
  fromPrevRate: number | null;
  /** Conversion from the top of the funnel: its first step with a count. */
  fromStartRate: number;
  /**
   * Same stage in the immediately-preceding window of as many business days.
   * Null when there is no earlier data (see {@link TopOfFunnel.earlierData}).
   */
  prevCount: number | null;
  /** count - prevCount; null, never the count itself, when there is no earlier data. */
  countDelta: number | null;
}

export interface TopOfFunnel {
  stages: FunnelStageMetric[];
  /** Closed Won over the first step with a count; null when no step counted anything. */
  overallConversion: number | null;
  window: { from: string; to: string };
  previousWindow: { from: string; to: string };
  /**
   * False unless the instance's first record is at or before the start of the
   * earlier window: with nothing (or only part of a period) to compare with,
   * the screens say "no earlier data" instead of a change that only repeats
   * the count (Bastian's PRD, section 8 item 17).
   */
  earlierData: boolean;
}

interface FunnelCounts {
  callsMade: number;
  callsConnected: number;
  meetingsBooked: number;
  meetingsSat: number;
  opportunities: number;
  proposals: number;
  closedWon: number;
}

/**
 * A lead's move into `discovery_booked`, as an audit event. Only `funnelCounts`
 * under a cohort filter still counts bookings this way (per move, by the move);
 * everywhere else a booking is the Overview's (`leadMeetings` over
 * `leadsInPeriod`). Consumers must alias `audit_events AS ae` and
 * `JOIN leads l ON l.id = ae.entity_id`.
 */
function bookedEventWhere(from: string, to: string) {
  return dsql`ae.action = 'lead.stage_changed'
      AND ae.entity_type = 'lead'
      AND ae.after->>'status' = ${stageSql("meeting_booked")}
      AND ae.created_at >= ${from}::timestamptz AND ae.created_at < ${to}::timestamptz`;
}

async function funnelCounts(
  db: DbOrTx,
  from: string,
  to: string,
  opts: { ownerId?: string; source?: string; vertical?: string; leadSource?: string } = {},
): Promise<FunnelCounts> {
  const { ownerId, source, vertical, leadSource } = opts;
  const ownerCalls = ownerId ? dsql`c.owner_id = ${ownerId}` : dsql`TRUE`;
  const ownerDeals = ownerId ? dsql`d.owner_id = ${ownerId}` : dsql`TRUE`;
  const ownerLeads = ownerId ? dsql`l.owner_id = ${ownerId}` : dsql`TRUE`;
  // Cohort filters are contact-level (source) / company-level (vertical), so they
  // select the SAME cohort across call stages and deal stages — a call joins its
  // matched contact `ct`, a deal joins its own contact — keeping the conversion
  // rates honest. Every query aliases contacts `ct` and companies `co`, so the
  // two fragments are reused verbatim. A set filter excludes rows with no matched
  // contact (an unmatched outbound dial), which is correct — we can't attribute it.
  //
  // The lead source is the LEAD's (the contact's copy is rarely filled), so a
  // contact is in its cohort when one of their leads names it: the same
  // contact-level cohort across calls, leads and deals. It rides in
  // `cohortSource`, the other "where did they come from" filter, keyed by
  // `leadSourceKey` so an old "Sales Navigator" counts with sales_navigator.
  const cohortLeadSource = leadSource
    ? dsql`EXISTS (SELECT 1 FROM leads ls WHERE ls.contact_id = ct.id AND ${leadSourceKey(dsql`ls.lead_source`)} = ${leadSourceKey(leadSource)})`
    : dsql`TRUE`;
  const cohortSource = dsql`${source ? dsql`ct.source = ${source}` : dsql`TRUE`} AND ${cohortLeadSource}`;
  const cohortVertical = vertical ? dsql`co.vertical = ${vertical}` : dsql`TRUE`;
  // A proposal counts when it was SENT, on the day it was sent (Bastian's PRD of
  // section 8 item 11). It counted every upload by its upload time, so
  // a test deal's blank upload read "1 sent" while no deal was at Proposal.
  // Sent means one of two things in the data:
  // - a `proposals` row (a quote we built or a document uploaded) whose status
  //   says it went out: sent, accepted or rejected. It is dated by the first
  //   time `update_quote` or the quote page set such a status, else by the date
  //   typed on it (business midnight of that day), else by when it was saved
  //   with that status already on it;
  // - a closing document from Corsac (a paper kind that closes the deal, such
  //   as an SOW) somebody pressed Send on (`deal_papers.sent_at`). It is never
  //   a `proposals` row, so the two cannot count one document twice.
  // A draft, a blank status, or a staged document nobody sent is not a proposal sent.
  const zone = businessTimeZone();
  const sentStatus = (col: SQL) => dsql`lower(trim(${col})) IN ('sent', 'accepted', 'rejected')`;
  const proposalsSent = dsql`(
      SELECT pr.deal_id, COALESCE(
        (SELECT MIN(qa.created_at) FROM audit_events qa
          WHERE qa.action = 'quote.updated' AND qa.entity_id = pr.deal_id
            AND qa.after->>'quoteId' = pr.id AND ${sentStatus(dsql`qa.after->>'status'`)}),
        pr.proposal_date::timestamp AT TIME ZONE ${zone},
        pr.created_at
      ) AS sent_at
      FROM proposals pr
      WHERE ${sentStatus(dsql`pr.status`)}
      UNION ALL
      -- A closing document sent is a proposal sent: a kind its pipeline marks as closing the deal (DEAL-11).
      SELECT dp.deal_id, dp.sent_at FROM deal_papers dp JOIN deals pd ON pd.id = dp.deal_id
      JOIN option_list_items pk ON pk.list = 'paper_kind:' || pd.pipeline_id AND pk.key = dp.kind AND pk.role = 'closes'
      WHERE dp.sent_at IS NOT NULL
    )`;
  // Booked and sat are the Overview's own counts (Bastian): leads that
  // reached Discovery booked / sat in the window, every step counted
  // (`leadMeetings` over `leadsInPeriod`, cumulative). That reads no cohort, so
  // with a source, vertical or lead-source filter set the two older queries
  // below count them instead (a booking per audited move, sat by
  // discovery_completed_at), and only that filtered funnel can differ.
  const cohortSet = Boolean(source || vertical || leadSource);
  const [callRows, dealRows, propRows, bookedRows, satRows, meetings] = await Promise.all([
    db.execute(dsql`
      SELECT
        COUNT(*)::int AS made,
        COUNT(*) FILTER (WHERE ${connectedCall()})::int AS connected
      FROM calls c
      LEFT JOIN contacts ct ON ct.id = c.contact_id
      LEFT JOIN companies co ON co.id = ct.company_id
      -- Calls MADE: an inbound call is somebody calling us, not a dial, and
      -- counted 41 of 406 here (Bastian's PRD of 5 Oct, section 8 item 15).
      -- Connected is of the same calls, so the step between them stays a rate.
      WHERE c.direction = 'outbound'
        AND c.started_at >= ${from}::timestamptz AND c.started_at < ${to}::timestamptz
        AND ${ownerCalls} AND ${cohortSource} AND ${cohortVertical}
        AND NOT ${touchesTestRecord(dsql`c.contact_id`, dsql`c.deal_id`)}
    `),
    db.execute(dsql`
      SELECT
        COUNT(*) FILTER (
          WHERE d.created_at >= ${from}::timestamptz AND d.created_at < ${to}::timestamptz
        )::int AS opportunities,
        COUNT(*) FILTER (
          WHERE d.status = 'won' AND d.won_at >= ${from}::timestamptz AND d.won_at < ${to}::timestamptz
        )::int AS won
      FROM deals d
      LEFT JOIN contacts ct ON ct.id = d.contact_id
      LEFT JOIN companies co ON co.id = COALESCE(d.company_id, ct.company_id)
      WHERE ${ownerDeals} AND ${cohortSource} AND ${cohortVertical}
        AND NOT ${isTestDeal(dsql`d.id`)}
    `),
    db.execute(dsql`
      SELECT COUNT(*)::int AS proposals
      FROM ${proposalsSent} sent
      JOIN deals d ON d.id = sent.deal_id
      LEFT JOIN contacts ct ON ct.id = d.contact_id
      LEFT JOIN companies co ON co.id = COALESCE(d.company_id, ct.company_id)
      WHERE sent.sent_at >= ${from}::timestamptz AND sent.sent_at < ${to}::timestamptz
        AND ${ownerDeals} AND ${cohortSource} AND ${cohortVertical}
        AND NOT ${isTestDeal(dsql`d.id`)}
    `),
    // Cohort only: leads that entered discovery_booked in the window (audit
    // event), joined to their contact/company so the cohort filters apply,
    // each with the meeting it booked in the window, if one was added.
    cohortSet ? db.execute(dsql`
      SELECT ae.id AS unit, m.id AS meeting_id, m.google_event_id, m.company_id, m.scheduled_at
      FROM audit_events ae
      JOIN leads l ON l.id = ae.entity_id
      LEFT JOIN contacts ct ON ct.id = l.contact_id
      LEFT JOIN companies co ON co.id = COALESCE(l.company_id, ct.company_id)
      LEFT JOIN LATERAL (
        SELECT dm.id, dm.google_event_id, dm.company_id, dm.scheduled_at FROM discovery_meetings dm
        WHERE dm.lead_id = l.id AND dm.booked_at >= ${from}::timestamptz AND dm.booked_at < ${to}::timestamptz
        ORDER BY dm.booked_at, dm.id LIMIT 1
      ) m ON TRUE
      WHERE ${bookedEventWhere(from, to)}
        AND ${ownerLeads} AND ${cohortSource} AND ${cohortVertical}
        AND NOT ${isTestLead(dsql`l.id`)}
    `) : null,
    // Cohort only: distinct leads that entered discovery_completed in the
    // window (discovery_completed_at, stamped on first entry), same joins,
    // each with the meeting it sat in the window, if one was recorded.
    cohortSet ? db.execute(dsql`
      SELECT DISTINCT ON (l.id) l.id AS unit, m.id AS meeting_id, m.google_event_id, m.company_id, m.scheduled_at
      FROM leads l
      LEFT JOIN contacts ct ON ct.id = l.contact_id
      LEFT JOIN companies co ON co.id = COALESCE(l.company_id, ct.company_id)
      LEFT JOIN LATERAL (
        SELECT dm.id, dm.google_event_id, dm.company_id, dm.scheduled_at FROM discovery_meetings dm
        WHERE dm.lead_id = l.id AND dm.outcome = 'sat'
          AND dm.scheduled_at >= ${from}::timestamptz AND dm.scheduled_at < ${to}::timestamptz
        ORDER BY dm.scheduled_at, dm.id LIMIT 1
      ) m ON TRUE
      WHERE l.discovery_completed_at >= ${from}::timestamptz
        AND l.discovery_completed_at < ${to}::timestamptz
        AND ${ownerLeads} AND ${cohortSource} AND ${cohortVertical}
        AND NOT ${isTestLead(dsql`l.id`)}
    `) : null,
    cohortSet
      ? null
      : leadsInPeriod(db, { from: new Date(from), to: new Date(to), ownerId, mode: "cumulative" }).then(leadMeetings),
  ]);
  const c = (callRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const d = (dealRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const p = (propRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  // The people of one meeting count once (`meetingKey`); a booking or a sat lead with no meeting is its own.
  const meetingCount = (rows: unknown) => new Set((rows as Array<Record<string, unknown>> | null ?? []).map((r) => r.meeting_id
    ? meetingKey({ id: String(r.meeting_id), googleEventId: (r.google_event_id as string | null) ?? null, companyId: (r.company_id as string | null) ?? null, scheduledAt: new Date(r.scheduled_at as string) })
    : `unit:${r.unit}`)).size;
  return {
    callsMade: Number(c.made ?? 0),
    callsConnected: Number(c.connected ?? 0),
    // Cumulative, so `sat` is every meeting that sat in the window, counted once however many people it had.
    meetingsBooked: meetings ? meetings.bookedAll : meetingCount(bookedRows),
    meetingsSat: meetings ? meetings.sat : meetingCount(satRows),
    opportunities: Number(d.opportunities ?? 0),
    proposals: Number(p.proposals ?? 0),
    closedWon: Number(d.won ?? 0),
  };
}

/**
 * Top-of-funnel connected report (brief §2): Calls Made → Connected → Meetings
 * Booked → Meetings Sat → Opportunities → Proposals → Closed Won. Each stage
 * carries its count, conversion-from-previous, conversion-from-start, and the
 * same stage in the immediately-preceding equal-length window (with delta).
 * Scope to one rep with ownerId; omit for the whole team. `source`/`vertical`/
 * `leadSource` split the WHOLE funnel by a contact-level cohort (each applied via
 * the deal's / matched-call's contact, its company or its leads), so conversion
 * stays honest. Call-level
 * splits (direction, campaign) live on the call-activity report, and deal-size on
 * the deal reports — none of those span calls→deals consistently.
 */
export async function topOfFunnel(
  db: DbOrTx,
  opts: { from: Date; to: Date; ownerId?: string; source?: string; vertical?: string; leadSource?: string },
): Promise<TopOfFunnel> {
  const { from, to, ownerId, source, vertical, leadSource } = opts;
  // The earlier window is as many business days as this one touches, ending
  // where this one starts, and starts at business midnight as every period
  // does. Counting calendar days rather than rounding the span keeps its
  // length the same all day: a window ending at now used to grow a day at noon.
  const dayNumber = (d: Date) => Date.parse(businessDateString(d)) / 86_400_000;
  const days = dayNumber(new Date(to.getTime() - 1)) - dayNumber(from) + 1;
  const prevFrom = businessDaysAgo(Math.max(1, days), from);
  const cohort = { ownerId, source, vertical, leadSource };
  const [cur, prev, settings, wonStage, firstRows] = await Promise.all([
    funnelCounts(db, from.toISOString(), to.toISOString(), cohort),
    funnelCounts(db, prevFrom.toISOString(), from.toISOString(), cohort),
    getSettings(db),
    closingStageName(db, "won"),
    // The first record anything in this funnel could count: a lead, a call or a
    // deal. Inside an async arrow so a client that throws on contact rejects
    // this Promise.all rather than leaving the four above it unhandled.
    (async () => db.execute(dsql`
      SELECT LEAST(
        (SELECT MIN(created_at) FROM leads WHERE NOT ${isTestLead(dsql`leads.id`)}),
        (SELECT MIN(started_at) FROM calls WHERE NOT ${touchesTestRecord(dsql`calls.contact_id`, dsql`calls.deal_id`)}),
        (SELECT MIN(created_at) FROM deals WHERE NOT ${isTestDeal(dsql`deals.id`)})
      ) AS first_at
    `))(),
  ]);
  const firstAt = (firstRows as unknown as Array<Record<string, unknown>>)[0]?.first_at;
  // Only a fully covered earlier window is compared: one that starts before
  // the first record holds a few days set against a whole period, and its
  // "change" says nothing.
  const earlierData = firstAt != null && new Date(firstAt as string | Date) <= prevFrom;
  // The meeting steps count two lead stages and the last counts the won stage,
  // so they take this instance's names for them. Nothing configured, and every
  // step reads as it always has.
  const named = (slug: string, fallback: string) =>
    configuredStageLabel(settings.leadStageLabels, slug) || fallback;
  // The call steps only mean something where somebody can dial. An instance
  // with no telephony and no call logged by hand in either window opened its
  // funnel on two rows of zeros — the same rule My Week uses for its call tiles.
  const withCalls = features.cloudtalk() || cur.callsMade > 0 || prev.callsMade > 0;
  const order: Array<{ key: keyof FunnelCounts; label: string }> = [
    ...(withCalls
      ? [
          { key: "callsMade" as const, label: "Calls Made" },
          { key: "callsConnected" as const, label: "Calls Connected" },
        ]
      : []),
    { key: "meetingsBooked", label: named(STAGE_KEY.meeting_booked, "Meetings Booked") },
    { key: "meetingsSat", label: named(STAGE_KEY.meeting_held, "Meetings Sat") },
    { key: "opportunities", label: "Opportunities Created" },
    { key: "proposals", label: "Proposals Sent" },
    { key: "closedWon", label: wonStage ?? "Closed Won" },
  ];
  const rate = (num: number, den: number) => (den > 0 ? num / den : 0);
  // The top is the first step that counted anything. It was always Calls Made,
  // so a cohort with no calls divided every step, and the overall rate, by zero.
  const top = order.find((o) => cur[o.key] > 0);
  const start = top ? cur[top.key] : 0;
  const stages: FunnelStageMetric[] = order.map((o, i) => {
    const count = cur[o.key];
    const prevStageCount = i > 0 ? cur[order[i - 1]!.key] : null;
    return {
      key: o.key,
      label: o.label,
      count,
      // Falsy covers stage 0 (no predecessor) AND a predecessor that counted 0:
      // `rate(x, 0)` is 0, and a fabricated 0% sorts first in the dashboard's
      // "largest funnel constraint" pick and in the Claude narrative prompt — a
      // cohort with no calls logged (a rep filter, a short window, a workspace
      // not on CloudTalk) blamed Calls Connected while the genuinely weakest
      // step went unnamed. No denominator, no rate.
      fromPrevRate: prevStageCount ? rate(count, prevStageCount) : null,
      fromStartRate: rate(count, start),
      prevCount: earlierData ? prev[o.key] : null,
      countDelta: earlierData ? count - prev[o.key] : null,
    };
  });
  return {
    stages,
    overallConversion: top ? rate(cur.closedWon, start) : null,
    window: { from: from.toISOString(), to: to.toISOString() },
    previousWindow: { from: prevFrom.toISOString(), to: from.toISOString() },
    earlierData,
  };
}

export interface ForecastMonth {
  month: string; // YYYY-MM
  /** The currency every figure on this row is billed in — one row per (month, currency). */
  currency: string;
  /** Open deal value with an expected close in this month (brief §14). */
  openPipelineCentimes: string;
  /** Standard weighted forecast (value x stage probability) by expected close month. */
  standardForecastCentimes: string;
  /** Claude-weighted forecast (value x latest Claude close probability), same month bucket (brief §14). */
  claudeForecastCentimes: string;
  /** Closed-Won revenue by ACTUAL won date in this month (brief §16/§17). */
  closedWonCentimes: string;
}

/**
 * Month keys YYYY-MM from `from`'s month through `to`'s month, inclusive.
 *
 * `from` and `to` name months as calendar dates held at UTC midnight, the way
 * `snapshotForecast` reads its `snapshotOn`, so they are read back in UTC. They
 * are not instants: which month an instant falls in is the business
 * calendar's, and callers pick theirs with `businessMonth`. Reading these in
 * the business zone instead would put UTC midnight on the 1st into the month
 * before for any instance west of Greenwich.
 */
function monthKeys(from: Date, to: Date): string[] {
  const keys: string[] = [];
  const d = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), 1));
  const end = new Date(Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), 1));
  while (d <= end) {
    keys.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`);
    d.setUTCMonth(d.getUTCMonth() + 1);
  }
  return keys;
}

/**
 * Monthly forecast-vs-actual (brief §14, §17). Per month: open pipeline and
 * standard weighted forecast bucketed by EXPECTED close date, and closed-won
 * revenue bucketed by ACTUAL won date (the two use different date fields per the
 * brief §28). Months are the business calendar's: `expected_close` is already a
 * date, and `won_at` is bucketed in the business zone (below). The
 * Claude-forecast column is added later.
 *
 * One row per (month, currency): a USD forecast and an AED forecast are different
 * numbers and there is no rate to merge them with. `snapshotForecast` locks these
 * rows verbatim, so a blend here would be a wrong number frozen into history.
 */
export async function forecastByMonth(
  db: DbOrTx,
  range: { from: Date; to: Date },
  opts: { pipeline?: string } = {},
): Promise<ForecastMonth[]> {
  const months = monthKeys(range.from, range.to);
  if (months.length === 0) return [];
  // A month with no deals still needs a currency to label its zero with, and on
  // an instance that does not bill in USD a hard-coded "0 USD" row is a wrong
  // number on the chart. The instance's own default is the only honest answer.
  const { defaultCurrency } = await getSettings(db);
  // `won_at` is a timestamptz, so `date_trunc` buckets it in the POSTGRES
  // session zone — UTC in the container. A deal won at 02:00 on 1 October in
  // Dubai is 22:00 UTC on 30 September and landed in the wrong month; the same
  // deal the Reports date pills (business zone, see reports/params.ts) counted
  // in October.
  //
  // The WINDOW has to move with the bucket or they disagree at both ends:
  // `'2026-09-01'::timestamptz` is UTC midnight, so that same deal would be
  // bucketed into September and then excluded from the query that produces it.
  // `::timestamp AT TIME ZONE <zone>` reads the naive date as a wall clock in
  // the instance's zone, which is what the month means to the person reading
  // the chart.
  const zone = businessTimeZone();
  const startDate = `${months[0]}-01`;
  const [ly, lm] = months[months.length - 1]!.split("-").map(Number);
  const boundDate = `${lm === 12 ? ly! + 1 : ly}-${String(lm === 12 ? 1 : lm! + 1).padStart(2, "0")}-01`;
  const [openRows, closedRows] = await Promise.all([
    db.execute(dsql`
      SELECT
        to_char(date_trunc('month', d.expected_close), 'YYYY-MM') AS month,
        d.currency,
        COALESCE(SUM(d.value_centimes), 0)::text AS open_value,
        COALESCE(
          SUM((d.value_centimes * ps.probability) / 100) FILTER (WHERE ps.probability IS NOT NULL),
          0
        )::text AS weighted_value,
        COALESCE(
          SUM((d.value_centimes * pred.close_probability) / 100) FILTER (WHERE pred.close_probability IS NOT NULL),
          0
        )::text AS claude_value
      FROM deals d
      JOIN pipeline_stages ps ON ps.id = d.stage_id
      LEFT JOIN LATERAL (
        SELECT close_probability FROM deal_predictions dp
        WHERE dp.deal_id = d.id ORDER BY dp.created_at DESC LIMIT 1
      ) pred ON true
      WHERE d.status = 'open' AND d.expected_close IS NOT NULL
        AND d.expected_close >= ${startDate}::date AND d.expected_close < ${boundDate}::date
        AND NOT ${isTestDeal(dsql`d.id`)} ${onPipeline(dsql`d.pipeline_id`, opts.pipeline)}
      GROUP BY 1, 2
    `),
    db.execute(dsql`
      SELECT
        to_char(date_trunc('month', d.won_at AT TIME ZONE ${zone}), 'YYYY-MM') AS month,
        d.currency,
        COALESCE(SUM(d.value_centimes), 0)::text AS closed_value
      FROM deals d
      WHERE d.status = 'won'
        AND d.won_at >= ${startDate}::timestamp AT TIME ZONE ${zone}
        AND d.won_at < ${boundDate}::timestamp AT TIME ZONE ${zone}
        AND NOT ${isTestDeal(dsql`d.id`)} ${onPipeline(dsql`d.pipeline_id`, opts.pipeline)}
      GROUP BY 1, 2
    `),
  ]);
  const key = (month: string, currency: string) => `${month}|${currency}`;
  const currenciesByMonth = new Map<string, Set<string>>();
  const seen = (month: string, currency: string) => {
    const s = currenciesByMonth.get(month);
    if (s) s.add(currency);
    else currenciesByMonth.set(month, new Set([currency]));
  };
  const openMap = new Map<string, { open: string; weighted: string; claude: string }>();
  for (const r of openRows as unknown as Array<Record<string, unknown>>) {
    const [month, currency] = [String(r.month), String(r.currency)];
    seen(month, currency);
    openMap.set(key(month, currency), {
      open: String(r.open_value),
      weighted: String(r.weighted_value),
      claude: String(r.claude_value),
    });
  }
  const closedMap = new Map<string, string>();
  for (const r of closedRows as unknown as Array<Record<string, unknown>>) {
    const [month, currency] = [String(r.month), String(r.currency)];
    seen(month, currency);
    closedMap.set(key(month, currency), String(r.closed_value));
  }
  return months.flatMap((m) =>
    // A month with no deals at all still gets one all-zeros row: a zero has no
    // currency, and the month spine (and the zero-forecast lock) must not move.
    [...(currenciesByMonth.get(m) ?? new Set([defaultCurrency]))].sort().map((currency) => ({
      month: m,
      currency,
      openPipelineCentimes: openMap.get(key(m, currency))?.open ?? "0",
      standardForecastCentimes: openMap.get(key(m, currency))?.weighted ?? "0",
      claudeForecastCentimes: openMap.get(key(m, currency))?.claude ?? "0",
      closedWonCentimes: closedMap.get(key(m, currency)) ?? "0",
    })),
  );
}

export interface PipelineForecastComparison {
  /** Total Open Pipeline (§4), per currency. */
  openValues: CurrencyTotal[];
  /** Standard weighted pipeline (§5), per currency. */
  standardWeightedValues: CurrencyTotal[];
  /** Claude-predicted pipeline: SUM(value x latest Claude close probability) (§5, §8), per currency. */
  claudePredictedValues: CurrencyTotal[];
  /**
   * Share of open DEALS that currently have a Claude prediction. A count share,
   * not a value share: a value ratio would put AED centimes over a USD+AED
   * denominator, and there is no rate here to make that number mean anything.
   */
  predictionCoveragePct: number;
}

/**
 * Open / standard-weighted / Claude-predicted pipeline side by side (brief §5).
 * Every total is per-currency like {@link pipelineByStage}: summing across
 * currencies produced one blended figure the dashboard then labelled USD.
 */
export async function pipelineForecastComparison(
  db: DbOrTx,
  pipelineSlug: string,
): Promise<PipelineForecastComparison> {
  const rows = await db.execute(dsql`
    SELECT
      d.currency,
      COUNT(*)::int AS open_count,
      COUNT(*) FILTER (WHERE pred.close_probability IS NOT NULL)::int AS predicted_count,
      COALESCE(SUM(d.value_centimes), 0)::text AS open_value,
      COALESCE(SUM((d.value_centimes * ps.probability) / 100) FILTER (WHERE ps.probability IS NOT NULL), 0)::text AS weighted_value,
      COALESCE(SUM((d.value_centimes * pred.close_probability) / 100) FILTER (WHERE pred.close_probability IS NOT NULL), 0)::text AS claude_value
    FROM deals d
    JOIN pipeline_stages ps ON ps.id = d.stage_id
    JOIN pipelines p ON p.id = d.pipeline_id
    LEFT JOIN LATERAL (
      SELECT close_probability FROM deal_predictions dp
      WHERE dp.deal_id = d.id ORDER BY dp.created_at DESC LIMIT 1
    ) pred ON true
    WHERE p.slug = ${pipelineSlug} AND d.status = 'open'
      AND NOT ${isTestDeal(dsql`d.id`)}
    GROUP BY d.currency
  `);
  const all = rows as unknown as Array<Record<string, unknown>>;
  const openCount = all.reduce((acc, r) => acc + Number(r.open_count), 0);
  const predictedCount = all.reduce((acc, r) => acc + Number(r.predicted_count), 0);
  return {
    openValues: byCurrency(all, "open_value"),
    standardWeightedValues: byCurrency(all, "weighted_value"),
    claudePredictedValues: byCurrency(all, "claude_value"),
    predictionCoveragePct: openCount > 0 ? Math.round((predictedCount / openCount) * 1000) / 10 : 0,
  };
}

interface PredictedCloseVariance {
  dealId: string;
  title: string;
  expectedClose: string | null;
  predictedClose: string | null;
  /** predicted − expected, in days (positive = Claude sees it slipping later). */
  varianceDays: number;
}

/**
 * Open deals whose latest Claude-predicted close date differs materially from the
 * rep-entered expected close (brief §15): |predicted − expected| >= minDays.
 */
export async function predictedCloseVariance(
  db: DbOrTx,
  opts: { minDays?: number; limit?: number } = {},
): Promise<PredictedCloseVariance[]> {
  const minDays = opts.minDays ?? 14;
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const rows = await db.execute(dsql`
    SELECT d.id, d.title, d.expected_close::text AS expected, pred.predicted_close::text AS predicted,
      (pred.predicted_close - d.expected_close) AS variance_days
    FROM deals d
    JOIN LATERAL (
      SELECT predicted_close FROM deal_predictions dp
      WHERE dp.deal_id = d.id ORDER BY dp.created_at DESC LIMIT 1
    ) pred ON true
    WHERE d.status = 'open'
      AND d.expected_close IS NOT NULL AND pred.predicted_close IS NOT NULL
      AND ABS(pred.predicted_close - d.expected_close) >= ${minDays}
      AND NOT ${isTestDeal(dsql`d.id`)}
    ORDER BY ABS(pred.predicted_close - d.expected_close) DESC
    LIMIT ${limit}
  `);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    dealId: r.id as string,
    title: r.title as string,
    expectedClose: (r.expected as string | null) ?? null,
    predictedClose: (r.predicted as string | null) ?? null,
    varianceDays: Number(r.variance_days),
  }));
}

export interface PredictionAccuracy {
  /** Closed deals in the window that had a prediction (with backfilled outcome). */
  scoredDeals: number;
  wonCount: number;
  lostCount: number;
  /** Avg Claude probability on deals that were WON (higher = better calibrated). */
  avgProbWon: number | null;
  /** Avg Claude probability on deals that were LOST (lower = better). */
  avgProbLost: number | null;
  /** Brier score: mean((prob − outcome)²), 0-1, lower is better. */
  brierScore: number | null;
}

/**
 * How well Claude's predictions matched reality over a window (brief §18), built
 * from the actual_outcome backfilled when a deal closed. Calibration + Brier
 * score. This is prediction accuracy; a locked-snapshot forecast-error report is
 * a separate follow-up (needs a monthly snapshot table).
 */
export async function predictionAccuracy(
  db: DbOrTx,
  window: { from: Date; to: Date },
): Promise<PredictionAccuracy> {
  const from = window.from.toISOString();
  const to = window.to.toISOString();
  const rows = await db.execute(dsql`
    WITH latest AS (
      SELECT DISTINCT ON (dp.deal_id) dp.deal_id, dp.close_probability, dp.actual_outcome
      FROM deal_predictions dp
      WHERE dp.actual_outcome IS NOT NULL
      ORDER BY dp.deal_id, dp.created_at DESC
    )
    SELECT
      COUNT(*)::int AS scored,
      COUNT(*) FILTER (WHERE l.actual_outcome = 'won')::int AS won,
      COUNT(*) FILTER (WHERE l.actual_outcome = 'lost')::int AS lost,
      AVG(l.close_probability) FILTER (WHERE l.actual_outcome = 'won') AS avg_prob_won,
      AVG(l.close_probability) FILTER (WHERE l.actual_outcome = 'lost') AS avg_prob_lost,
      AVG(POWER(l.close_probability / 100.0 - (CASE WHEN l.actual_outcome = 'won' THEN 1 ELSE 0 END), 2)) AS brier
    FROM latest l
    JOIN deals d ON d.id = l.deal_id
    WHERE COALESCE(d.won_at, d.lost_at) >= ${from}::timestamptz
      AND COALESCE(d.won_at, d.lost_at) < ${to}::timestamptz
      AND NOT ${isTestDeal(dsql`d.id`)}
  `);
  const r = (rows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const oneDp = (v: unknown) => (v == null ? null : Math.round(Number(v) * 10) / 10);
  return {
    scoredDeals: Number(r.scored ?? 0),
    wonCount: Number(r.won ?? 0),
    lostCount: Number(r.lost ?? 0),
    avgProbWon: oneDp(r.avg_prob_won),
    avgProbLost: oneDp(r.avg_prob_lost),
    brierScore: r.brier == null ? null : Math.round(Number(r.brier) * 1000) / 1000,
  };
}

/**
 * Lock today's forecast for the next `monthsAhead` months into forecast_snapshots
 * (brief §18). Reuses {@link forecastByMonth} so the snapshot is exactly the live
 * number. Idempotent per (day, month, currency) — re-running the nightly job writes
 * nothing new. Returns the count of rows actually written.
 */
export async function snapshotForecast(
  db: DbOrTx,
  snapshotOn: string,
  monthsAhead = 6,
): Promise<number> {
  const from = new Date(`${snapshotOn}T00:00:00Z`);
  const to = new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + monthsAhead, 1));
  const months = await forecastByMonth(db, { from, to });
  let written = 0;
  for (const m of months) {
    const res = await db
      .insert(forecastSnapshots)
      .values({
        id: newId("fsnap"),
        snapshotOn,
        forecastMonth: m.month,
        currency: m.currency,
        openCentimes: BigInt(m.openPipelineCentimes),
        standardCentimes: BigInt(m.standardForecastCentimes),
        claudeCentimes: BigInt(m.claudeForecastCentimes),
      })
      .onConflictDoNothing({
        target: [
          forecastSnapshots.snapshotOn,
          forecastSnapshots.forecastMonth,
          forecastSnapshots.currency,
        ],
      })
      .returning({ id: forecastSnapshots.id });
    written += res.length;
  }
  return written;
}

interface ForecastErrorRow {
  month: string; // YYYY-MM
  /** The currency the forecast and the actual are both in — one row per (month, currency). */
  currency: string;
  /** The day the compared forecast was locked (entering the month). */
  lockedOn: string;
  standardForecastCentimes: string;
  claudeForecastCentimes: string;
  actualClosedWonCentimes: string;
  /** actual − forecast (positive = we beat the forecast). */
  standardErrorCentimes: string;
  claudeErrorCentimes: string;
  /** |forecast − actual| / actual × 100, one decimal; null when the month had no wins. */
  standardAbsPctError: number | null;
  claudeAbsPctError: number | null;
}

/**
 * Forecast-error report (brief §18): for each month in the window that has a
 * locked snapshot, compare the forecast locked *entering* that month (the
 * earliest snapshot on/after the 1st) against the month's actual closed-won.
 * Months with no snapshot are omitted — there is nothing to measure against.
 *
 * Forecast and actual are matched within one currency. Snapshots written before
 * migration 0071 are a USD+AED blend and carry the 'MIXED' sentinel: they are
 * skipped rather than reported as a miss nobody made.
 */
export async function forecastError(
  db: DbOrTx,
  window: { from: Date; to: Date },
): Promise<ForecastErrorRow[]> {
  const months = monthKeys(window.from, window.to);
  if (months.length === 0) return [];
  const zone = businessTimeZone();
  const rows = await db.execute(dsql`
    WITH locked AS (
      SELECT DISTINCT ON (fs.forecast_month, fs.currency)
        fs.forecast_month, fs.currency, fs.snapshot_on, fs.standard_centimes, fs.claude_centimes
      FROM forecast_snapshots fs
      WHERE fs.forecast_month >= ${months[0]} AND fs.forecast_month <= ${months[months.length - 1]}
        AND fs.snapshot_on >= (fs.forecast_month || '-01')::date
        AND fs.currency <> 'MIXED'
      ORDER BY fs.forecast_month, fs.currency, fs.snapshot_on ASC
    ),
    actuals AS (
      SELECT to_char(date_trunc('month', won_at AT TIME ZONE ${zone}), 'YYYY-MM') AS m,
             currency,
             COALESCE(SUM(value_centimes), 0)::text AS actual
      FROM deals
      WHERE status = 'won' AND won_at IS NOT NULL
        AND NOT ${isTestDeal(dsql`deals.id`)}
      GROUP BY 1, 2
    )
    SELECT l.forecast_month AS month, l.currency, l.snapshot_on::text AS locked_on,
           l.standard_centimes::text AS standard, l.claude_centimes::text AS claude,
           COALESCE(a.actual, '0') AS actual
    FROM locked l
    LEFT JOIN actuals a ON a.m = l.forecast_month AND a.currency = l.currency
    ORDER BY l.forecast_month, l.currency
  `);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => {
    const standard = BigInt(String(r.standard));
    const claude = BigInt(String(r.claude));
    const actual = BigInt(String(r.actual));
    const absPct = (forecast: bigint): number | null => {
      if (actual <= 0n) return null;
      const diff = forecast > actual ? forecast - actual : actual - forecast;
      return Math.round((Number(diff) / Number(actual)) * 1000) / 10;
    };
    return {
      month: String(r.month),
      currency: String(r.currency),
      lockedOn: String(r.locked_on),
      standardForecastCentimes: standard.toString(),
      claudeForecastCentimes: claude.toString(),
      actualClosedWonCentimes: actual.toString(),
      standardErrorCentimes: (actual - standard).toString(),
      claudeErrorCentimes: (actual - claude).toString(),
      standardAbsPctError: absPct(standard),
      claudeAbsPctError: absPct(claude),
    };
  });
}

export interface RiskyDeal {
  dealId: string;
  title: string;
  valueCentimes: string | null;
  /** The deal's own billing currency — `valueCentimes` is meaningless without it. */
  currency: string;
  expectedClose: string | null;
  predictedClose: string | null;
  closeProbability: number;
  riskLevel: string;
  topRiskFactors: string[];
  recommendedAction: string | null;
}

/**
 * Highest-risk open opportunities by their latest Claude prediction (brief §12,
 * §13, §26): High risk first, then lowest close probability, then largest value
 * within its own currency — so the deals most in need of attention (with their
 * risk factors + recommended action) surface first.
 */
export async function riskiestDeals(
  db: DbOrTx,
  opts: { limit?: number; pipeline?: string } = {},
): Promise<RiskyDeal[]> {
  const limit = Math.min(Math.max(opts.limit ?? 10, 1), 100);
  const rows = await db.execute(dsql`
    SELECT d.id, d.title, d.value_centimes::text AS value, d.currency,
      d.expected_close::text AS expected, pred.predicted_close::text AS predicted,
      pred.close_probability, pred.risk_level, pred.top_risk_factors, pred.recommended_action
    FROM deals d
    JOIN LATERAL (
      SELECT * FROM deal_predictions dp WHERE dp.deal_id = d.id ORDER BY dp.created_at DESC LIMIT 1
    ) pred ON true
    WHERE d.status = 'open' AND NOT ${isTestDeal(dsql`d.id`)} ${onPipeline(dsql`d.pipeline_id`, opts.pipeline)}
    ORDER BY
      (CASE pred.risk_level WHEN 'high' THEN 3 WHEN 'medium' THEN 2 ELSE 1 END) DESC,
      pred.close_probability ASC,
      -- Value only ranks WITHIN a currency, the rule the deals table follows
      -- (see app/(crm)/deals/sort.ts): AED and USD are ~3.67x apart with no rate
      -- to convert, so raw centimes would put a 100,000 AED deal above a 30,000
      -- USD one worth four times more — and the cut at LIMIT would follow it.
      d.currency,
      d.value_centimes DESC NULLS LAST
    LIMIT ${limit}
  `);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    dealId: r.id as string,
    title: r.title as string,
    valueCentimes: (r.value as string | null) ?? null,
    currency: r.currency as string,
    expectedClose: (r.expected as string | null) ?? null,
    predictedClose: (r.predicted as string | null) ?? null,
    closeProbability: Number(r.close_probability),
    riskLevel: r.risk_level as string,
    topRiskFactors: (r.top_risk_factors as string[] | null) ?? [],
    recommendedAction: (r.recommended_action as string | null) ?? null,
  }));
}

export interface TargetAttainment {
  ownerId: string | null; // null = team
  name: string | null;
  /** The target's own currency; closed and open below are that currency only. */
  currency: string;
  targetCentimes: string;
  closedCentimes: string;
  /** Closed / Target x 100 (§22/§23); null if no target. */
  attainmentPct: number | null;
  /** Target − Closed (may be negative once exceeded). */
  remainingCentimes: string;
  /** Open pipeline with an expected close inside the period. */
  openPipelineCentimes: string;
  /** Open pipeline / remaining target x 100; null once the target is met. */
  pipelineCoveragePct: number | null;
}

export interface TargetProgress {
  period: "month" | "quarter" | "year";
  periodStart: string;
  periodEnd: string;
  /**
   * The headline: the team target in the default currency, else the first other
   * currency by code. It is `teamByCurrency[0]`; null when the team has none.
   */
  team: TargetAttainment | null;
  /** Every team target for the period, one per currency: the default first, then by code. */
  teamByCurrency: TargetAttainment[];
  /** One row per rep target, so a rep with a target in two currencies has two. */
  reps: TargetAttainment[];
  /**
   * The open pipeline with an expected close in the period, per owner (null:
   * nobody's) and currency, every currency whether or not it has a target: the
   * figure the coverage divides, for the standup's "Pipeline expected to close
   * this quarter" (Bastian).
   */
  closing: Array<{ ownerId: string | null; currency: string; valueCentimes: string }>;
}

function periodEndOf(period: "month" | "quarter" | "year", start: string): string {
  const [y, m, d] = start.split("-").map(Number);
  const dt = new Date(Date.UTC(y!, m! - 1, d!));
  if (period === "month") dt.setUTCMonth(dt.getUTCMonth() + 1);
  else if (period === "quarter") dt.setUTCMonth(dt.getUTCMonth() + 3);
  else dt.setUTCFullYear(dt.getUTCFullYear() + 1);
  return dt.toISOString().slice(0, 10);
}

const pct = (num: bigint, den: bigint): number | null =>
  den > 0n ? Number((num * 1000n) / den) / 10 : null;

function attainment(
  ownerId: string | null,
  name: string | null,
  currency: string,
  target: bigint,
  closed: bigint,
  open: bigint,
): TargetAttainment {
  const remaining = target - closed;
  return {
    ownerId,
    name,
    currency,
    targetCentimes: target.toString(),
    closedCentimes: closed.toString(),
    attainmentPct: target > 0n ? pct(closed, target) : null,
    remainingCentimes: remaining.toString(),
    openPipelineCentimes: open.toString(),
    pipelineCoveragePct: remaining > 0n ? pct(open, remaining) : null,
  };
}

/**
 * Target attainment for a period (brief §21-§23). Team grain (a NULL-owner
 * target per currency) plus one row per rep target. Closed revenue is won value by
 * won_at inside the period; open pipeline is open value with an expected close
 * inside the period; coverage = open / remaining target.
 *
 * A target is set in one currency, so it is measured against deals billed in that
 * same currency and nothing else — a 100 000 AED deal must not count 1:1 against a
 * USD target. Revenue in a currency nobody has a target in simply has no target to
 * count towards; that is the honest answer without an exchange rate.
 */
export async function targetProgress(
  db: DbOrTx,
  opts: { period: "month" | "quarter" | "year"; periodStart: string },
): Promise<TargetProgress> {
  // Snapped to the period's first day, as `set_target` stores it: asked about
  // "this quarter" with today's date, the window ran from today and matched no
  // stored target at all. Under the workspace's financial year, the same one
  // `setTarget` snaps by, so any day of the period finds the period.
  const { fiscalYearStartMonth, defaultCurrency } = await getSettings(db);
  const periodStart = normalizePeriodStart(opts.period, opts.periodStart, fiscalYearStartMonth);
  const periodEnd = periodEndOf(opts.period, periodStart);
  // A target period is a month/quarter/year as a PERSON means it, so its
  // boundaries are business midnights. `'2026-09-01'::timestamptz` is UTC
  // midnight, which on Asia/Dubai counted the first four hours of the 1st
  // towards the previous period's attainment.
  const zone = businessTimeZone();
  const zoned = (date: string) => dsql`${date}::timestamp AT TIME ZONE ${zone}`;
  const [targetRows, closedRows, openRows] = await Promise.all([
    db.execute(dsql`
      SELECT t.owner_id, t.currency, t.target_value_centimes::text AS target, u.name
      FROM sales_targets t
      LEFT JOIN users u ON u.id = t.owner_id
      WHERE t.period = ${opts.period} AND t.period_start = ${periodStart}::date AND t.measure IS NULL
    `),
    db.execute(dsql`
      SELECT owner_id, currency, COALESCE(SUM(value_centimes), 0)::text AS closed
      FROM deals
      WHERE status = 'won'
        AND won_at >= ${zoned(periodStart)} AND won_at < ${zoned(periodEnd)}
        AND NOT ${isTestDeal(dsql`deals.id`)}
      GROUP BY owner_id, currency
    `),
    db.execute(dsql`
      SELECT owner_id, currency, COALESCE(SUM(value_centimes), 0)::text AS open
      FROM deals
      WHERE status = 'open' AND expected_close IS NOT NULL
        AND expected_close >= ${periodStart}::date AND expected_close < ${periodEnd}::date
        AND NOT ${isTestDeal(dsql`deals.id`)}
      GROUP BY owner_id, currency
    `),
  ]);
  // Keyed by owner *and* currency: a rep's USD target only ever sees their USD deals.
  const ownerKey = (ownerId: string, currency: string) => `${ownerId}|${currency}`;
  const fold = (rows: unknown, valueKey: string) => {
    const byOwner = new Map<string, bigint>();
    const teamTotal = new Map<string, bigint>();
    for (const r of rows as Array<Record<string, unknown>>) {
      const currency = String(r.currency);
      const v = BigInt(String(r[valueKey]));
      teamTotal.set(currency, (teamTotal.get(currency) ?? 0n) + v);
      if (r.owner_id != null) byOwner.set(ownerKey(String(r.owner_id), currency), v);
    }
    return { byOwner, teamTotal };
  };
  const closed = fold(closedRows, "closed");
  const open = fold(openRows, "open");
  const teamByCurrency: TargetAttainment[] = [];
  const reps: TargetAttainment[] = [];
  for (const r of targetRows as unknown as Array<Record<string, unknown>>) {
    const target = BigInt(String(r.target));
    // Zero is a retired target. A target saved in the wrong currency is a second
    // target now rather than an overwrite, and nothing deletes one, so re-saving
    // it at 0 is how it comes off the dashboard and out of the narrative.
    if (target === 0n) continue;
    const currency = String(r.currency);
    if (r.owner_id == null) {
      teamByCurrency.push(
        attainment(
          null,
          "Team",
          currency,
          target,
          closed.teamTotal.get(currency) ?? 0n,
          open.teamTotal.get(currency) ?? 0n,
        ),
      );
    } else {
      const ownerId = String(r.owner_id);
      reps.push(
        attainment(
          ownerId,
          (r.name as string | null) ?? null,
          currency,
          target,
          closed.byOwner.get(ownerKey(ownerId, currency)) ?? 0n,
          open.byOwner.get(ownerKey(ownerId, currency)) ?? 0n,
        ),
      );
    }
  }
  // The default currency first, then by code: the headline below has to be the
  // same row on every read, not whichever one the query happened to return.
  teamByCurrency.sort(
    (a, b) =>
      Number(b.currency === defaultCurrency) - Number(a.currency === defaultCurrency) ||
      a.currency.localeCompare(b.currency),
  );
  return {
    period: opts.period,
    periodStart,
    periodEnd,
    team: teamByCurrency[0] ?? null,
    teamByCurrency,
    reps,
    closing: (openRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      ownerId: r.owner_id == null ? null : String(r.owner_id),
      currency: String(r.currency),
      valueCentimes: String(r.open),
    })),
  };
}

interface SourceRow {
  source: string;
  /**
   * CONTACTS created in the period, not leads. The two diverge in both
   * directions — a CSV import or an MCP `create_contact` makes a contact with
   * no lead, and an inbound lead merges onto an existing contact — so a tile
   * labelled "Leads captured" must read {@link leadsFunnel}'s `total` instead.
   */
  contacts: number;
  deals: number;
  won: number;
  lost: number;
  /** Won deal value from the source, per currency. */
  wonValues: CurrencyTotal[];
}

export async function sourceBreakdown(
  db: DbOrTx,
  /** Days back from business midnight, or a window from {@link reportWindow}. */
  period: number | { from: Date; to: Date } = 90,
): Promise<SourceRow[]> {
  const w = asWindow(period);
  const since = w.from.toISOString();
  const until = w.to.toISOString();
  // Won value is a second query rather than a `d.currency` in the GROUP BY: a
  // contact with both a USD and an AED deal would be counted once per currency
  // and the COUNT(DISTINCT c.id) would double.
  const [rows, valueRows] = await Promise.all([
    db.execute(dsql`
      SELECT
        c.source,
        COUNT(DISTINCT c.id)::int AS contacts,
        COUNT(DISTINCT d.id)::int AS deals,
        COUNT(DISTINCT d.id) FILTER (WHERE d.status = 'won')::int AS won,
        COUNT(DISTINCT d.id) FILTER (WHERE d.status = 'lost')::int AS lost
      FROM contacts c
      LEFT JOIN deals d ON d.contact_id = c.id AND NOT ${isTestDeal(dsql`d.id`)}
      WHERE c.created_at >= ${since}::timestamptz AND c.created_at < ${until}::timestamptz
        AND NOT ${isTestContact(dsql`c.id`)}
      GROUP BY c.source
      ORDER BY contacts DESC
    `),
    db.execute(dsql`
      SELECT c.source, d.currency, COALESCE(SUM(d.value_centimes), 0)::text AS won_value
      FROM contacts c
      JOIN deals d ON d.contact_id = c.id AND d.status = 'won' AND NOT ${isTestDeal(dsql`d.id`)}
      WHERE c.created_at >= ${since}::timestamptz AND c.created_at < ${until}::timestamptz
        AND NOT ${isTestContact(dsql`c.id`)}
      GROUP BY c.source, d.currency
    `),
  ]);
  const wonBySource = new Map<string, CurrencyTotal[]>(
    groupRows(valueRows as unknown as Array<Record<string, unknown>>, "source").map((g) => [
      String(g[0]!.source),
      byCurrency(g, "won_value"),
    ]),
  );
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    source: r.source as string,
    contacts: Number(r.contacts),
    deals: Number(r.deals),
    won: Number(r.won),
    lost: Number(r.lost),
    wonValues: wonBySource.get(String(r.source)) ?? [],
  }));
}

interface LeadSourceRow {
  /**
   * The source's key (`leadSourceKey`), so "Lusha" and "lusha" are one row.
   * "-" when none was set: never null, which `groupRows` would key as the
   * string "null" — a value a CSV can genuinely put in the column.
   */
  leadSource: string;
  /** One spelling of it as stored; null for "-". */
  asTyped: string | null;
  /** LEADS captured in the period — not contacts, unlike {@link SourceRow}. */
  leads: number;
  deals: number;
  won: number;
  lost: number;
  wonValues: CurrencyTotal[];
}

/**
 * {@link sourceBreakdown}'s other answer to "where did business come from": the
 * team's own lead source, where that one is the system's intake channel.
 *
 * A deal counts for the lead it was converted FROM and no other. Attaching a
 * second person to an opportunity converts their lead onto it as well, and
 * crediting their source too would count one deal, and its value, twice — so
 * the attached leads, which `deal_contacts` names, are left out: the rule
 * `getLeadByQualifiedDeal` reads a deal's origin by.
 */
export async function leadSourceBreakdown(
  db: DbOrTx,
  /** Days back from business midnight, or a window from {@link reportWindow}. */
  period: number | { from: Date; to: Date } = 90,
): Promise<LeadSourceRow[]> {
  const w = asWindow(period);
  const since = w.from.toISOString();
  const until = w.to.toISOString();
  const key = dsql`coalesce(${leadSourceKey(dsql`l.lead_source`)}, '-')`;
  const originating = dsql`d.id = l.qualified_deal_id
    AND NOT EXISTS (SELECT 1 FROM deal_contacts dc WHERE dc.deal_id = d.id AND dc.lead_id = l.id)
    AND NOT ${isTestDeal(dsql`d.id`)}`;
  const [rows, valueRows] = await Promise.all([
    db.execute(dsql`
      SELECT
        ${key} AS lead_source,
        min(btrim(l.lead_source)) AS as_typed,
        COUNT(*)::int AS leads,
        COUNT(DISTINCT d.id)::int AS deals,
        COUNT(DISTINCT d.id) FILTER (WHERE d.status = 'won')::int AS won,
        COUNT(DISTINCT d.id) FILTER (WHERE d.status = 'lost')::int AS lost
      FROM leads l
      LEFT JOIN deals d ON ${originating}
      WHERE l.created_at >= ${since}::timestamptz AND l.created_at < ${until}::timestamptz
        AND NOT ${isTestLead(dsql`l.id`)}
      GROUP BY 1
      ORDER BY leads DESC, 1
    `),
    db.execute(dsql`
      SELECT ${key} AS lead_source, d.currency, COALESCE(SUM(d.value_centimes), 0)::text AS won_value
      FROM leads l
      JOIN deals d ON ${originating} AND d.status = 'won'
      WHERE l.created_at >= ${since}::timestamptz AND l.created_at < ${until}::timestamptz
        AND NOT ${isTestLead(dsql`l.id`)}
      GROUP BY 1, d.currency
    `),
  ]);
  const wonBySource = new Map<string, CurrencyTotal[]>(
    groupRows(valueRows as unknown as Array<Record<string, unknown>>, "lead_source").map((g) => [
      String(g[0]!.lead_source),
      byCurrency(g, "won_value"),
    ]),
  );
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    leadSource: String(r.lead_source),
    asTyped: r.lead_source === "-" ? null : ((r.as_typed as string | null) ?? null),
    leads: Number(r.leads),
    deals: Number(r.deals),
    won: Number(r.won),
    lost: Number(r.lost),
    wonValues: wonBySource.get(String(r.lead_source)) ?? [],
  }));
}

/**
 * The stages a lead is worked through before it is decided, in ladder order.
 * Mirrors `LEAD_WORKING_STAGES` in modules/leads/service, kept local so a report
 * does not drag the whole lead-service import graph in for a few strings, plus
 * `nurture` last: off the stage bar, but not decided either, so a parked lead
 * is In progress here, on a chip of its own.
 *
 * This array is the ONLY place the funnel names a working stage: the SQL below
 * is generated from it, `inProgress` is summed from what that SQL returns, and
 * `reporting/service.test.ts` pins it against `lead_status` itself. A seventh
 * status therefore fails a test rather than silently landing in no tile.
 */
const WORKING_STAGES = [
  STAGE_KEY.start,
  STAGE_KEY.attempted,
  STAGE_KEY.reached,
  STAGE_KEY.meeting_booked,
  STAGE_KEY.meeting_held,
  STAGE_KEY.parked,
] as const;

/** One `COUNT(*) FILTER` per working stage, aliased `stage_<name>`. */
const stageCounts = dsql.join(
  WORKING_STAGES.map(
    (stage) =>
      dsql`COUNT(*) FILTER (WHERE status::text = ${stage})::int AS ${dsql.raw(`stage_${stage}`)}`,
  ),
  dsql`,
        `,
);

/**
 * A conversion counts once per opportunity, as on the Overview (Bastian
 * `countsConverted` in overview-progress): only the first lead converted into
 * an existing, real opportunity counts as converted. A second person converted
 * into the same one, or a lead whose opportunity is a test or was deleted (its
 * `qualified_deal_id` is set null), counts nowhere. `lead` is the leads alias.
 *
 * ponytail: "first" is by qualified_at, then id; the Overview dates a
 * conversion by its earliest evidence, which is qualified_at unless a
 * milestone was back-dated before it.
 */
export function countsConverted(lead: string): SQL {
  const l = dsql.raw(lead);
  return dsql`(${l}.status = ${stageSql("converted")} AND ${l}.qualified_deal_id IS NOT NULL
    AND NOT ${isTestDeal(dsql`${l}.qualified_deal_id`)}
    AND NOT EXISTS (
      SELECT 1 FROM leads prior_l
      WHERE prior_l.qualified_deal_id = ${l}.qualified_deal_id AND prior_l.status = ${stageSql("converted")}
        AND NOT ${isTestLead(dsql`prior_l.id`)}
        AND (prior_l.qualified_at, prior_l.id) < (${l}.qualified_at, ${l}.id)))`;
}

interface LeadsFunnel {
  total: number;
  /** Summed from `byStage`, so the chip row can never disagree with the tile. */
  inProgress: number;
  /** `inProgress` opened up, ladder order. Always six entries; an empty stage reports 0. */
  byStage: Array<{ stage: (typeof WORKING_STAGES)[number]; count: number }>;
  converted: number;
  disqualified: number;
  /** Share of *decided* leads that converted: converted / (converted + disqualified). */
  convertRate: number | null;
  bySource: Array<{ source: string; total: number; converted: number }>;
  /** "Why we lose leads" — disqualified counts by structured reason code. */
  byDisqualifyReason: Array<{ reason: string; count: number }>;
}

/**
 * Leads CAPTURED in the period, bucketed by where they stand today — a capture
 * cohort, not a period-activity report.
 *
 * Two identities hold, and the card leans on both: `inProgress = sum(byStage)`,
 * which is true by construction because `inProgress` is summed from the same
 * generated columns `byStage` is built from; and `total = inProgress + converted
 * + disqualified`, which is true as long as `WORKING_STAGES` plus converted and
 * disqualified cover every value of `lead_status`. That last one is not free —
 * a seventh status would land in no tile and leave the card printing a Captured
 * larger than its own tiles — so it is pinned by a test rather than by a comment.
 * The one gap it leaves is deliberate: Converted counts opportunities
 * ({@link countsConverted}), so a second person converted into one stays in
 * Captured and in no tile, as on the Overview.
 *
 * Bastian, 7 September: "when that moves to discovery sat it doesn't pull through
 * to the stats". It didn't. All four working stages were one In-progress tile,
 * so the card was inert to every stage move a rep makes: a lead at discovery
 * booked and one at discovery sat were indistinguishable inside "In progress".
 * `byStage` is that tile opened up.
 *
 * Do NOT re-key `converted` to `qualified_at` without redesigning the whole card.
 * Say a lead was captured 30 July and converted 31 August: on 7 September the
 * 30-day card would count its conversion without ever counting it in Captured,
 * so the tiles would sum to one more than the Captured printed above them.
 * `inProgress` has no decision date to re-key to, so the card would be
 * permanently mixed-basis. And the weekly trend's converted bar is drawn *inside*
 * its captured bar, which is only drawable while converted is a subset of the
 * cohort.
 *
 * What that rewrite would buy is real: a cohort card undercounts the decisions
 * made in its window whenever the lead was captured before the window began. The
 * dashboard's `topOfFunnel` is event-dated but counts meetings and deals
 * created, not lead decisions. That count is {@link leadDecisions}, a separate
 * report beside this one rather than a re-key of it.
 */
export async function leadsFunnel(
  db: DbOrTx,
  /** Days back from business midnight, or a window from {@link reportWindow}. */
  period: number | { from: Date; to: Date } = 90,
): Promise<LeadsFunnel> {
  const w = typeof period === "number" ? reportWindow({ periodDays: period }) : period;
  const captured = dsql`created_at >= ${w.from.toISOString()}::timestamptz AND created_at < ${w.to.toISOString()}::timestamptz`;
  const notTest = dsql`NOT ${isTestLead(dsql`leads.id`)}`;
  const [totalsRows, sourceRows, reasonRows] = await Promise.all([
    db.execute(dsql`
      SELECT
        COUNT(*)::int AS total,
        ${stageCounts},
        COUNT(*) FILTER (WHERE ${countsConverted("leads")})::int AS converted,
        COUNT(*) FILTER (WHERE status = ${stageSql("disqualified")})::int AS disqualified
      FROM leads
      WHERE ${captured} AND ${notTest}
    `),
    db.execute(dsql`
      SELECT
        source,
        COUNT(*)::int AS total,
        COUNT(*) FILTER (WHERE ${countsConverted("leads")})::int AS converted
      FROM leads
      WHERE ${captured} AND ${notTest}
      GROUP BY source
      ORDER BY total DESC
    `),
    db.execute(dsql`
      SELECT
        COALESCE(disqualified_reason_code, 'unspecified') AS reason,
        COUNT(*)::int AS count
      FROM leads
      WHERE status = ${stageSql("disqualified")}
        AND ${captured} AND ${notTest}
      GROUP BY 1
      ORDER BY count DESC
    `),
  ]);
  const t = (totalsRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const byStage = WORKING_STAGES.map((stage) => ({
    stage,
    count: Number(t[`stage_${stage}`] ?? 0),
  }));
  const converted = Number(t.converted ?? 0);
  const disqualified = Number(t.disqualified ?? 0);
  const decided = converted + disqualified;
  return {
    total: Number(t.total ?? 0),
    inProgress: byStage.reduce((n, s) => n + s.count, 0),
    byStage,
    converted,
    disqualified,
    convertRate: decided > 0 ? converted / decided : null,
    bySource: (sourceRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      source: r.source as string,
      total: Number(r.total),
      converted: Number(r.converted),
    })),
    byDisqualifyReason: (reasonRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      reason: r.reason as string,
      count: Number(r.count),
    })),
  };
}

interface LeadDecisions {
  /** Where the window starts: business-zone midnight on the day `periodDays` ago. ISO. */
  since: string;
  converted: number;
  disqualified: number;
  /** converted / (converted + disqualified); null when nothing was decided. */
  convertRate: number | null;
  /** Decided leads captured before `leadsFunnel`'s window for the same period. */
  capturedEarlier: number;
  byDisqualifyReason: Array<{ reason: string; count: number }>;
}

/**
 * Leads CONVERTED or DISQUALIFIED in the period, dated by the decision however
 * long ago the lead was captured — the event-dated twin of {@link leadsFunnel}.
 *
 * The window starts at midnight, business time, on the day `periodDays` ago
 * ({@link reportWindow}, as every report's does), because the card prints
 * "since {date}" and that is only true from that date's midnight. The funnel
 * starts at the same instant, so `capturedEarlier` (decided here, captured
 * before `since`) plus the funnel's decided is this report's decided, with no
 * leads falling between the two cards.
 *
 * `qualified_at` is the only complete conversion signal. The audit log is not:
 * `addDealContact` writes `deal.contact_added`, never `lead.converted`.
 *
 * It counts decisions that still stand. `removeDealContact` puts the lead's
 * old status back and NULLs `qualified_at` (modules/deals/contacts.ts), so a
 * conversion undone that way drops out of past periods too, as it does from the
 * funnel; a disqualified lead that is deleted goes the same way. Nothing
 * records the undone conversion, so keeping it would need a column of its own.
 * The status predicates keep the rule in the SQL, so a reopen path that left an
 * old `disqualified_at` behind could not count one lead twice.
 */
export async function leadDecisions(
  db: DbOrTx,
  /** Days back from business midnight, or a window from {@link reportWindow}. */
  period: number | { from: Date; to: Date } = 90,
  now = new Date(),
): Promise<LeadDecisions> {
  const w = asWindow(period, now);
  const from = w.from.toISOString();
  const to = w.to.toISOString();
  const disqualifiedIn = dsql`status = ${stageSql("disqualified")}
        AND disqualified_at >= ${from}::timestamptz AND disqualified_at < ${to}::timestamptz`;
  const notTest = dsql`NOT ${isTestLead(dsql`leads.id`)}`;
  const [totalsRows, reasonRows] = await Promise.all([
    db.execute(dsql`
      SELECT
        COUNT(*) FILTER (WHERE status = ${stageSql("converted")})::int AS converted,
        COUNT(*) FILTER (WHERE status = ${stageSql("disqualified")})::int AS disqualified,
        -- The funnel's own cutoff, the same business midnight, so the two cards add up.
        COUNT(*) FILTER (WHERE created_at < ${from}::timestamptz)::int AS captured_earlier
      FROM leads
      WHERE ((${countsConverted("leads")}
          AND qualified_at >= ${from}::timestamptz AND qualified_at < ${to}::timestamptz)
        OR (${disqualifiedIn}))
        AND ${notTest}
    `),
    db.execute(dsql`
      SELECT
        COALESCE(disqualified_reason_code, 'unspecified') AS reason,
        COUNT(*)::int AS count
      FROM leads
      WHERE ${disqualifiedIn} AND ${notTest}
      GROUP BY 1
      ORDER BY count DESC
    `),
  ]);
  const t = (totalsRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const converted = Number(t.converted ?? 0);
  const disqualified = Number(t.disqualified ?? 0);
  const decided = converted + disqualified;
  return {
    since: from,
    converted,
    disqualified,
    convertRate: decided > 0 ? converted / decided : null,
    capturedEarlier: Number(t.captured_earlier ?? 0),
    byDisqualifyReason: (reasonRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      reason: r.reason as string,
      count: Number(r.count),
    })),
  };
}

export interface LeadsTrendPoint {
  /** ISO date of the week's first day. */
  weekStart: string;
  captured: number;
  converted: number;
}

/** Weekly inbound volume — leads captured each week and how many of that week's
 * cohort have since converted. Fills empty weeks so the trend has no gaps. */
export async function leadsTrend(db: DbOrTx, weeks = 8): Promise<LeadsTrendPoint[]> {
  // The team's week start (`business_week_start`) on the instance's calendar,
  // not the container's: the Reports periods work that way too.
  const zone = businessTimeZone();
  const thisWeek = weekTrunc(dsql`now() AT TIME ZONE ${zone}`);
  const rows = await db.execute(dsql`
    WITH weeks AS (
      SELECT generate_series(
        ${thisWeek} - make_interval(weeks => ${weeks - 1}),
        ${thisWeek},
        interval '1 week'
      ) AS week_start
    )
    SELECT
      to_char(w.week_start, 'YYYY-MM-DD') AS week_start,
      COUNT(l.id)::int AS captured,
      COUNT(l.id) FILTER (WHERE ${countsConverted("l")})::int AS converted
    FROM weeks w
    LEFT JOIN leads l ON ${weekTrunc(dsql`l.created_at AT TIME ZONE ${zone}`)} = w.week_start
      AND NOT ${isTestLead(dsql`l.id`)}
    GROUP BY w.week_start
    ORDER BY w.week_start
  `);
  return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
    weekStart: String(r.week_start),
    captured: Number(r.captured),
    converted: Number(r.converted),
  }));
}

interface ResponsivenessReport {
  medianResponseHours: number | null;
  slaMet: number;
  slaBreached: number;
  overduePerOwner: Array<{ ownerName: string; count: number }>;
}

export async function responsiveness(
  db: DbOrTx,
  /** Days back from business midnight, or a window from {@link reportWindow}. */
  period: number | { from: Date; to: Date } = 90,
): Promise<ResponsivenessReport> {
  const w = asWindow(period);
  const since = w.from.toISOString();
  const until = w.to.toISOString();
  const [slaRows, overdueRows] = await Promise.all([
    db.execute(dsql`
      SELECT
        percentile_cont(0.5) WITHIN GROUP (ORDER BY (payload->>'responseMs')::numeric)
          AS median_ms,
        COUNT(*) FILTER (WHERE event_type = 'sla_met')::int AS met,
        COUNT(*) FILTER (WHERE event_type = 'sla_breached')::int AS breached
      FROM analytics_events
      WHERE event_type IN ('sla_met', 'sla_breached')
        AND occurred_at >= ${since}::timestamptz AND occurred_at < ${until}::timestamptz
        AND NOT ${touchesTestRecord(dsql`analytics_events.contact_id`, dsql`analytics_events.deal_id`)}
    `),
    db.execute(dsql`
      SELECT COALESCE(u.name, 'Unassigned') AS owner_name, COUNT(*)::int AS count
      FROM tasks t
      LEFT JOIN users u ON u.id = t.owner_id
      WHERE t.completed_at IS NULL AND t.dismissed_at IS NULL AND t.due_at < now()
      GROUP BY u.name
      ORDER BY count DESC
    `),
  ]);
  const sla = (slaRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  return {
    medianResponseHours: sla.median_ms ? Number(sla.median_ms) / 3_600_000 : null,
    slaMet: Number(sla.met ?? 0),
    slaBreached: Number(sla.breached ?? 0),
    overduePerOwner: (overdueRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      ownerName: r.owner_name as string,
      count: Number(r.count),
    })),
  };
}

export interface MyWeek {
  tasksDue: number;
  overdueSla: number;
  idleDeals: Array<{
    id: string;
    title: string;
    contactId: string;
    contactName: string;
    stageName: string;
    idleDays: number;
    warmthScore: number;
  }>;
  pipelinePulse: Array<{
    pipelineName: string;
    openCount: number;
    /**
     * Open value per currency. Never summed across currencies -- same rule the
     * partners list already follows for net paid. Empty when the pipeline has
     * no open deals.
     */
    values: Array<{ currency: string; valueCentimes: string }>;
  }>;
  /** Monday 00:00 of the business week this was read in. */
  weekStart: Date;
  /**
   * The reader's open tasks due on each day of this business week, Monday
   * first, every day present — a quiet Wednesday is a 0, not a gap. A past day
   * that still has tasks on it is overdue work, which is how the strip draws it.
   */
  days: Array<{ date: string; open: number }>;
  /** The reader's open tasks due before this week began — overdue from earlier. */
  overdueEarlier: number;
  /** Tasks the reader completed this week so far, and over the same span of last week. */
  done: { thisWeek: number; lastWeek: number };
  /**
   * The reader's calls this week so far and over the same span of last week,
   * counted by {@link callActivity} — so "a call", "a conversation" and "a
   * meeting booked" mean here exactly what they mean on the Reports Calls tab.
   */
  calls: {
    thisWeek: { dials: number; connected: number; meetingsBooked: number };
    lastWeek: { dials: number; connected: number; meetingsBooked: number };
  };
  /**
   * The reader's open deals per WORKING stage, in pipeline order — won and lost
   * stages left out, empty working stages kept so the pipeline still reads left
   * to right. Only pipelines holding at least one of the reader's deals.
   */
  stages: Array<{
    pipelineName: string;
    stageName: string;
    stageSlug: string;
    open: number;
  }>;
}

function foldPipelinePulse(
  rows: Array<Record<string, unknown>>,
): MyWeek["pipelinePulse"] {
  const byPipeline = new Map<string, MyWeek["pipelinePulse"][number]>();
  for (const r of rows) {
    const name = r.pipeline_name as string;
    let entry = byPipeline.get(name);
    if (!entry) {
      entry = { pipelineName: name, openCount: 0, values: [] };
      byPipeline.set(name, entry);
    }
    entry.openCount += Number(r.open_count);
    if (r.currency) entry.values.push({ currency: r.currency as string, valueCentimes: String(r.value) });
  }
  return [...byPipeline.values()];
}

/** One person's assigned work, or the whole team when userId is undefined. */
export async function myWeek(
  db: DbOrTx,
  userId: string | undefined,
  now: Date = new Date(),
): Promise<MyWeek> {
  // One clock for the whole page. The strip, the week-to-date counts and the
  // tiles all read "now" from here rather than half from the app and half from
  // Postgres, which is the fault that had a task due on the boundary landing in
  // one figure and not the one beside it.
  const zone = businessTimeZone();
  const weekStart = businessWeekStart(now, zone);
  // Eight days on is always inside next week, whatever a DST change did to the
  // length of this one; its Monday is where this week ends.
  const weekEnd = businessWeekStart(new Date(weekStart.getTime() + 8 * 86_400_000), zone);
  const lastWeekStart = businessWeekStart(new Date(weekStart.getTime() - 86_400_000), zone);
  // "This week so far" is compared with the same stretch of last week, not the
  // whole of it: by Tuesday lunchtime a full previous week always looks better.
  const sameTimeLastWeek = new Date(now.getTime() - 7 * 86_400_000);
  const at = (d: Date) => dsql`${d.toISOString()}::timestamptz`;
  const mine = userId ? dsql`owner_id = ${userId}` : dsql`TRUE`;
  const dealOwner = userId ? dsql`d.owner_id = ${userId}` : dsql`TRUE`;

  const [taskRows, idleRows, pulseRows, dayRows, stageRows, callsNow, callsThen] = await Promise.all([
    db.execute(dsql`
      SELECT
        COUNT(*) FILTER (
          WHERE dismissed_at IS NULL AND completed_at IS NULL
            AND due_at < ${at(now)} + interval '7 days'
            AND ${mine}
        )::int AS due,
        COUNT(*) FILTER (
          -- The replies promised to a customer (the tasks list's sla=response):
          -- a kickoff is delivery's work, and a Nurture come-back a date the rep chose.
          WHERE dismissed_at IS NULL AND completed_at IS NULL
            AND sla_kind IN ('first_response', 'rebook') AND due_at < ${at(now)} AND ${mine}
        )::int AS overdue_sla,
        COUNT(*) FILTER (
          WHERE dismissed_at IS NULL AND completed_at IS NULL AND due_at < ${at(weekStart)} AND ${mine}
        )::int AS overdue_earlier,
        COUNT(*) FILTER (
          WHERE completed_at >= ${at(weekStart)} AND completed_at < ${at(now)}
            AND ${mine}
        )::int AS done_this,
        COUNT(*) FILTER (
          WHERE completed_at >= ${at(lastWeekStart)} AND completed_at < ${at(sameTimeLastWeek)}
            AND ${mine}
        )::int AS done_last
      FROM tasks
    `),
    db.execute(dsql`
      SELECT d.id, d.title, d.idle_days, d.warmth_score, ps.name AS stage_name,
             c.id AS contact_id,
             TRIM(c.first_name || ' ' || c.last_name) AS contact_name
      FROM deals d
      JOIN pipeline_stages ps ON ps.id = d.stage_id
      JOIN contacts c ON c.id = d.contact_id
      WHERE d.status = 'open'
        AND d.idle_days >= 5
        AND ${dealOwner}
        AND NOT ${isTestDeal(dsql`d.id`)}
      ORDER BY d.warmth_score ASC, d.idle_days DESC
      LIMIT 8
    `),
    db.execute(dsql`
      SELECT p.name AS pipeline_name,
             p.position,
             d.currency,
             COUNT(d.id)::int AS open_count,
             COALESCE(SUM(d.value_centimes), 0)::text AS value
      FROM pipelines p
      LEFT JOIN deals d ON d.pipeline_id = p.id
        AND d.status = 'open'
        AND ${dealOwner}
        AND NOT ${isTestDeal(dsql`d.id`)}
      GROUP BY p.id, p.name, p.position, d.currency
      ORDER BY p.position
    `),
    // Grouped on the business-zone calendar date, so a task due at 23:30 Dubai
    // time lands on its own day rather than on the next one in UTC.
    db.execute(dsql`
      SELECT to_char(due_at AT TIME ZONE ${zone}, 'YYYY-MM-DD') AS day, COUNT(*)::int AS n
      FROM tasks
      WHERE dismissed_at IS NULL AND completed_at IS NULL AND ${mine}
        AND due_at >= ${at(weekStart)} AND due_at < ${at(weekEnd)}
      GROUP BY 1
    `),
    db.execute(dsql`
      SELECT p.name AS pipeline_name, ps.name AS stage_name, ps.slug AS stage_slug,
             COUNT(d.id)::int AS open
      FROM pipelines p
      JOIN pipeline_stages ps ON ps.pipeline_id = p.id AND NOT ps.is_won AND NOT ps.is_lost
      LEFT JOIN deals d ON d.stage_id = ps.id AND d.status = 'open'
        AND ${dealOwner}
        AND NOT ${isTestDeal(dsql`d.id`)}
      WHERE EXISTS (
        SELECT 1 FROM deals mine WHERE mine.pipeline_id = p.id AND mine.status = 'open'
          AND ${userId ? dsql`mine.owner_id = ${userId}` : dsql`TRUE`}
          AND NOT ${isTestDeal(dsql`mine.id`)}
      )
      GROUP BY p.id, p.name, p.position, ps.id, ps.name, ps.slug, ps.position
      ORDER BY p.position, ps.position
    `),
    // Dials are outbound (PRD item 15: inbound is not a dial).
    callActivity(db, { from: weekStart, to: now, ownerId: userId, direction: "outbound" }),
    callActivity(db, { from: lastWeekStart, to: sameTimeLastWeek, ownerId: userId, direction: "outbound" }),
  ]);
  const callCounts = (c: CallActivity) => ({
    dials: c.totalDials,
    connected: c.connected,
    meetingsBooked: c.meetingsBooked,
  });
  const t = (taskRows as unknown as Array<Record<string, unknown>>)[0] ?? {};
  const perDay = new Map(
    (dayRows as unknown as Array<Record<string, unknown>>).map((r) => [String(r.day), Number(r.n)]),
  );
  return {
    tasksDue: Number(t.due ?? 0),
    overdueSla: Number(t.overdue_sla ?? 0),
    idleDeals: (idleRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string,
      title: r.title as string,
      contactId: r.contact_id as string,
      contactName: r.contact_name as string,
      stageName: r.stage_name as string,
      idleDays: Number(r.idle_days),
      warmthScore: Number(r.warmth_score),
    })),
    // One row per (pipeline, currency) now, so fold them back to one entry per
    // pipeline. A pipeline with no open deals still arrives (LEFT JOIN) with a
    // null currency -- that is the empty-values case, not a currency.
    pipelinePulse: foldPipelinePulse(pulseRows as unknown as Array<Record<string, unknown>>),
    weekStart,
    days: Array.from({ length: 7 }, (_, i) => {
      // Noon, not midnight, so a DST jump cannot push the day onto its neighbour.
      const date = businessDateString(new Date(weekStart.getTime() + i * 86_400_000 + 12 * 3_600_000), zone);
      return { date, open: perDay.get(date) ?? 0 };
    }),
    overdueEarlier: Number(t.overdue_earlier ?? 0),
    done: { thisWeek: Number(t.done_this ?? 0), lastWeek: Number(t.done_last ?? 0) },
    calls: { thisWeek: callCounts(callsNow), lastWeek: callCounts(callsThen) },
    stages: (stageRows as unknown as Array<Record<string, unknown>>).map((r) => ({
      pipelineName: String(r.pipeline_name),
      stageName: String(r.stage_name),
      stageSlug: String(r.stage_slug),
      open: Number(r.open),
    })),
  };
}

// Calls and meetings reporting lives in activity.ts; re-exported so imports stay as they were.
import { callActivity, type CallActivity } from "./activity";
export { callActivity, recentCalls, parseMeetingDeliveries, recentMeetings, meetingProduced, meetingLengthMatches, assembleRecentMeetings } from "./activity";
export type { CallActivity, MeetingContactRow } from "./activity";
