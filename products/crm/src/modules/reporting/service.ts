import { sql as dsql, type SQL } from "drizzle-orm";
import { sumByCurrency } from "@/common/money";
import { businessTimeZone, features } from "@/config/env";
import {
  businessDateString,
  businessDayBounds,
  businessDaysAgo,
  businessWeekStart,
  parseBusinessInstant,
} from "@/common/business-days";
import type { DbOrTx } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { configuredStageLabel } from "@/modules/leads/stage-labels";
import { leadSourceKey } from "@/modules/leads/repository";
import { closingStageName } from "@/modules/pipelines/service";
import { normalizePeriodStart } from "@/modules/targets/service";
import { isTestDeal, isTestLead, touchesTestRecord } from "@/modules/test-records/service";
import { meetingKey } from "@/modules/meetings/rules";
import { ReportError } from "./errors";
import { weekTrunc } from "./week-sql";
import { leadMeetings, leadsInPeriod } from "./overview-progress";
import { connectedCall } from "./outbound-calls";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { stageSql } from "@/modules/leads/stage-sql";

/** Read-only. Test records are left out of every query, through the predicates in modules/test-records. */

/**
 * There is no rate to convert between currencies, so every total stays per currency. Largest first; an
 * empty array means zero.
 */
export interface CurrencyTotal {
  currency: string;
  valueCentimes: string;
}

function byCurrency(rows: Array<Record<string, unknown>>, valueKey: string): CurrencyTotal[] {
  return sumByCurrency(
    rows.map((r) => ({
      // A LEFT JOIN miss arrives with a null currency and a zero value; sumByCurrency drops zeros.
      currency: String(r.currency ?? ""),
      valueCentimes: String(r[valueKey]),
    })),
  ).map((t) => ({ currency: t.currency, valueCentimes: t.total.toString() }));
}

/** First-seen order. Splitting an aggregate by currency multiplies its rows; the callers fold them back. */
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
 * [from, to), on the business clock: `periodDays` back is midnight that many days before today, running to
 * now. Two business dates win over `periodDays`, `to` inclusive. `from` alone runs to now; `to` alone
 * starts `periodDays` before it.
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

/** As one [from, to). */
function asWindow(period: number | { from: Date; to: Date }, now?: Date): { from: Date; to: Date } {
  return typeof period === "number" ? reportWindow({ periodDays: period }, now) : period;
}

export interface FunnelStage {
  stageId: string;
  stageName: string;
  position: number;
  isWon: boolean;
  isLost: boolean;
  /** Open deals in the stage right now: `periodDays` does not narrow it. A closing stage reads 0. */
  openCount: number;
  values: CurrencyTotal[];
  /** The only figure here the period moves. */
  enteredInPeriod: number;
}

export async function funnelForPipeline(
  db: DbOrTx,
  pipelineSlug: string,
  periodDays = 90,
  /** When given, "entered" counts within it instead of the last periodDays. */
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
  values: CurrencyTotal[];
  weightedValues: CurrencyTotal[];
}

export interface PipelineByStage {
  stages: PipelineStageRow[];
  /** Open deal value over non-terminal stages, per currency. */
  totalOpen: CurrencyTotal[];
  /** Open deal value x stage probability, per currency. */
  totalWeighted: CurrencyTotal[];
}

/**
 * Non-terminal stages and open deals only. A NULL probability contributes 0 to weighted but still counts
 * toward open.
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
  /** Won value by actual won date in the window, per currency. */
  closedRevenue: CurrencyTotal[];
  wonCount: number;
  lostCount: number;
  /** won / (won + lost) x 100, one decimal; null if none decided. */
  winRatePct: number | null;
  /** That currency's closed revenue / its own won count. */
  avgDealSize: CurrencyTotal[];
}

/** By its slug; every pipeline when none is named. */
function onPipeline(pipelineId: SQL, slug: string | undefined): SQL {
  return slug ? dsql`AND ${pipelineId} IN (SELECT id FROM pipelines WHERE slug = ${slug})` : dsql``;
}

/** Dated by the actual close (won_at / lost_at), not creation. */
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
  // Win rate is a count ratio, so it spans currencies; average deal size only ever divides a currency by its
  // own won count.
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
  /** null for the first stage. */
  fromPrevRate: number | null;
  /** From the first step with a count. */
  fromStartRate: number;
  /**
   * The same stage in the window before, as many business days long. Null when there is no earlier data
   * ({@link TopOfFunnel.earlierData}).
   */
  prevCount: number | null;
  /** null, never the count itself, when there is no earlier data. */
  countDelta: number | null;
}

export interface TopOfFunnel {
  stages: FunnelStageMetric[];
  /** null when no step counted anything. */
  overallConversion: number | null;
  window: { from: string; to: string };
  previousWindow: { from: string; to: string };
  /**
   * False unless the instance's first record is at or before the start of the earlier window, so the screens
   * say "no earlier data" instead of a change.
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
 * Only `funnelCounts` under a cohort filter counts bookings per move; everywhere else use `leadMeetings`.
 * Alias `audit_events AS ae` and `JOIN leads l ON l.id = ae.entity_id`.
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
  // Cohort filters are contact-level (source) or company-level (vertical), so calls and deals select the
  // same cohort and the rates stay honest. Every query must alias contacts `ct` and companies `co`. A set
  // filter drops rows with no matched contact. The lead source is the lead's: a contact is in its cohort
  // when one of their leads names it, keyed by `leadSourceKey`.
  const cohortLeadSource = leadSource
    ? dsql`EXISTS (SELECT 1 FROM leads ls WHERE ls.contact_id = ct.id AND ${leadSourceKey(dsql`ls.lead_source`)} = ${leadSourceKey(leadSource)})`
    : dsql`TRUE`;
  const cohortSource = dsql`${source ? dsql`ct.source = ${source}` : dsql`TRUE`} AND ${cohortLeadSource}`;
  const cohortVertical = vertical ? dsql`co.vertical = ${vertical}` : dsql`TRUE`;
  // A proposal counts when it was sent, on the day it was sent: a `proposals` row whose status says it went
  // out (dated by its first mail or status change, else the typed date, else when it was saved), or a
  // closing document sent through Corsac (`deal_papers.sent_at`), which is never a `proposals` row. A draft,
  // a blank status or a staged document is not a proposal sent.
  const zone = businessTimeZone();
  const sentStatus = (col: SQL) => dsql`lower(trim(${col})) IN ('sent', 'accepted', 'rejected')`;
  const proposalsSent = dsql`(
      SELECT pr.deal_id, COALESCE(
        (SELECT MIN(qa.created_at) FROM audit_events qa
          WHERE qa.entity_id = pr.deal_id AND qa.after->>'quoteId' = pr.id
            AND (qa.action = 'quote.sent' OR (qa.action = 'quote.updated' AND ${sentStatus(dsql`qa.after->>'status'`)}))),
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
  // The Overview's own counts (`leadMeetings`), which read no cohort. With a source, vertical or lead-source
  // filter the two queries below count instead, and only that filtered funnel can differ.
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
    // Cohort only: a booking per audited move, with the meeting it booked in the window, if one was added.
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
    // Cohort only: by discovery_completed_at, with the meeting it sat in the window, if one was recorded.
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
  // By `meetingKey`; a booking or a sat lead with no meeting is its own.
  const meetingCount = (rows: unknown) => new Set((rows as Array<Record<string, unknown>> | null ?? []).map((r) => r.meeting_id
    ? meetingKey({ id: String(r.meeting_id), googleEventId: (r.google_event_id as string | null) ?? null, companyId: (r.company_id as string | null) ?? null, scheduledAt: new Date(r.scheduled_at as string) })
    : `unit:${r.unit}`)).size;
  return {
    callsMade: Number(c.made ?? 0),
    callsConnected: Number(c.connected ?? 0),
    // Cumulative: every meeting that sat in the window, once however many people it had.
    meetingsBooked: meetings ? meetings.bookedAll : meetingCount(bookedRows),
    meetingsSat: meetings ? meetings.sat : meetingCount(satRows),
    opportunities: Number(d.opportunities ?? 0),
    proposals: Number(p.proposals ?? 0),
    closedWon: Number(d.won ?? 0),
  };
}

/**
 * Each step's count, conversions and change against the equal window before. `source`, `vertical` and
 * `leadSource` split the whole funnel by one cohort. Direction and campaign are on the call report
 * instead, because they do not span calls to deals.
 */
export async function topOfFunnel(
  db: DbOrTx,
  opts: { from: Date; to: Date; ownerId?: string; source?: string; vertical?: string; leadSource?: string },
): Promise<TopOfFunnel> {
  const { from, to, ownerId, source, vertical, leadSource } = opts;
  // As many business days as this window touches, ending where it starts. Counting calendar days rather than
  // rounding the span keeps the length the same all day.
  const dayNumber = (d: Date) => Date.parse(businessDateString(d)) / 86_400_000;
  const days = dayNumber(new Date(to.getTime() - 1)) - dayNumber(from) + 1;
  const prevFrom = businessDaysAgo(Math.max(1, days), from);
  const cohort = { ownerId, source, vertical, leadSource };
  const [cur, prev, settings, wonStage, firstRows] = await Promise.all([
    funnelCounts(db, from.toISOString(), to.toISOString(), cohort),
    funnelCounts(db, prevFrom.toISOString(), from.toISOString(), cohort),
    getSettings(db),
    closingStageName(db, "won"),
    // The first lead, call or deal. Inside an async arrow, so a client that throws at once rejects this
    // Promise.all instead of leaving the others unhandled.
    (async () => db.execute(dsql`
      SELECT LEAST(
        (SELECT MIN(created_at) FROM leads WHERE NOT ${isTestLead(dsql`leads.id`)}),
        (SELECT MIN(started_at) FROM calls WHERE NOT ${touchesTestRecord(dsql`calls.contact_id`, dsql`calls.deal_id`)}),
        (SELECT MIN(created_at) FROM deals WHERE NOT ${isTestDeal(dsql`deals.id`)})
      ) AS first_at
    `))(),
  ]);
  const firstAt = (firstRows as unknown as Array<Record<string, unknown>>)[0]?.first_at;
  // Only a fully covered earlier window is compared.
  const earlierData = firstAt != null && new Date(firstAt as string | Date) <= prevFrom;
  const named = (slug: string, fallback: string) =>
    configuredStageLabel(settings.leadStageLabels, slug) || fallback;
  // An instance with no telephony and no call logged in either window has no call steps, as on My Week.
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
  // The first step that counted anything, not always Calls Made, or a cohort with no calls would divide by
  // zero.
  const top = order.find((o) => cur[o.key] > 0);
  const start = top ? cur[top.key] : 0;
  const stages: FunnelStageMetric[] = order.map((o, i) => {
    const count = cur[o.key];
    const prevStageCount = i > 0 ? cur[order[i - 1]!.key] : null;
    return {
      key: o.key,
      label: o.label,
      count,
      // No denominator, no rate: a predecessor that counted 0 would give a false 0%, which "largest funnel
      // constraint" would pick first.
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
  /** One row per (month, currency). */
  currency: string;
  /** By expected close. */
  openPipelineCentimes: string;
  /** Value x stage probability, by expected close. */
  standardForecastCentimes: string;
  /** Value x latest Claude close probability, by expected close. */
  claudeForecastCentimes: string;
  /** By actual won date. */
  closedWonCentimes: string;
}

/**
 * Inclusive. `from` and `to` are calendar dates held at UTC midnight, so they are read back in UTC; the
 * business zone would put the 1st into the month before west of Greenwich. For an instant's month use
 * `businessMonth`.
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
 * Forecasts are bucketed by expected close and closed-won by actual won date, in business months. One row
 * per (month, currency), never blended: `snapshotForecast` locks these rows into history as they are.
 */
export async function forecastByMonth(
  db: DbOrTx,
  range: { from: Date; to: Date },
  opts: { pipeline?: string } = {},
): Promise<ForecastMonth[]> {
  const months = monthKeys(range.from, range.to);
  if (months.length === 0) return [];
  // A month with no deals still needs a currency for its zero: the instance's default.
  const { defaultCurrency } = await getSettings(db);
  // `date_trunc` on a timestamptz uses the Postgres session zone (UTC), so the bucket and the window are
  // both read in the business zone with `::timestamp AT TIME ZONE <zone>`. They must move together, or a
  // deal at a month's edge is bucketed in one month and excluded from it.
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
    // A month with no deals still gets one all-zeros row, so the month spine and the zero-forecast lock do not
    // move.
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

export interface TargetAttainment {
  ownerId: string | null; // null = team
  name: string | null;
  /** Closed and open below are that currency only. */
  currency: string;
  targetCentimes: string;
  closedCentimes: string;
  /** Closed / Target x 100; null if no target. */
  attainmentPct: number | null;
  /** Target - Closed; may be negative once exceeded. */
  remainingCentimes: string;
  /** Expected to close inside the period. */
  openPipelineCentimes: string;
  /** Open pipeline / remaining target x 100; null once the target is met. */
  pipelineCoveragePct: number | null;
}

export interface TargetProgress {
  period: "month" | "quarter" | "year";
  periodStart: string;
  periodEnd: string;
  /** The default currency's, else the first other by code: `teamByCurrency[0]`. Null when the team has none. */
  team: TargetAttainment | null;
  /** The default currency first, then by code. */
  teamByCurrency: TargetAttainment[];
  /** A rep with a target in two currencies has two. */
  reps: TargetAttainment[];
  /** Per owner (null: nobody's) and currency, whether or not it has a target. */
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
 * A target counts only deals billed in its own currency: there is no exchange rate, so revenue in a
 * currency with no target counts towards none. Coverage = open expected to close in the period / remaining
 * target.
 */
export async function targetProgress(
  db: DbOrTx,
  opts: { period: "month" | "quarter" | "year"; periodStart: string },
): Promise<TargetProgress> {
  // Snapped to the period's first day under the workspace's financial year, as `setTarget` stores it, or no
  // stored target would match.
  const { fiscalYearStartMonth, defaultCurrency } = await getSettings(db);
  const periodStart = normalizePeriodStart(opts.period, opts.periodStart, fiscalYearStartMonth);
  const periodEnd = periodEndOf(opts.period, periodStart);
  // A period's boundaries are business midnights: `'2026-09-01'::timestamptz` is UTC midnight.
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
  // By owner and currency: a rep's USD target only sees their USD deals.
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
    // Zero is a retired target: nothing deletes one, so re-saving it at 0 is how it comes off.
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
  // So the headline is the same row on every read.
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

/**
 * In ladder order, `nurture` last. A local copy of `LEAD_WORKING_STAGES`, so a report does not import the
 * lead service. The only place the funnel names a working stage: the SQL is generated from it, and
 * `reporting/service.test.ts` checks it against `lead_status`.
 */
const WORKING_STAGES = [
  STAGE_KEY.start,
  STAGE_KEY.attempted,
  STAGE_KEY.reached,
  STAGE_KEY.meeting_booked,
  STAGE_KEY.meeting_held,
  STAGE_KEY.parked,
] as const;

/** Aliased `stage_<name>`. */
const stageCounts = dsql.join(
  WORKING_STAGES.map(
    (stage) =>
      dsql`COUNT(*) FILTER (WHERE status::text = ${stage})::int AS ${dsql.raw(`stage_${stage}`)}`,
  ),
  dsql`,
        `,
);

/**
 * Only the first lead converted into an existing, real opportunity counts. A second person into the same
 * one, or a lead whose opportunity is a test or was deleted, counts nowhere. `lead` is the leads alias.
 * First is by qualified_at, then id.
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
  /** Summed from `byStage`, so the two cannot disagree. */
  inProgress: number;
  /** In ladder order; an empty stage reports 0. */
  byStage: Array<{ stage: (typeof WORKING_STAGES)[number]; count: number }>;
  converted: number;
  disqualified: number;
  /** converted / (converted + disqualified): of decided leads. */
  convertRate: number | null;
  bySource: Array<{ source: string; total: number; converted: number }>;
  byDisqualifyReason: Array<{ reason: string; count: number }>;
}

/**
 * Leads captured in the period, by where they stand today. `inProgress = sum(byStage)` and `total =
 * inProgress + converted + disqualified`, except that a second person converted into one opportunity is in
 * Captured and in no tile. Do not re-key `converted` to `qualified_at`: a lead captured before the window
 * would count as converted without being captured, and the trend draws converted inside captured.
 * Decisions by date are {@link leadDecisions}.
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
  /** Business midnight. ISO. */
  since: string;
  converted: number;
  disqualified: number;
  /** null when nothing was decided. */
  convertRate: number | null;
  /** Decided here, captured before the window `leadsFunnel` counts. */
  capturedEarlier: number;
  byDisqualifyReason: Array<{ reason: string; count: number }>;
}

/**
 * Dated by the decision, however long ago the lead was captured. Same window as {@link leadsFunnel}, so no
 * lead falls between the two cards. `qualified_at` is the only complete conversion signal:
 * `addDealContact` writes no `lead.converted`. Only decisions that still stand count: `removeDealContact`
 * NULLs `qualified_at`. The status predicates stay in the SQL, so a reopened lead with an old
 * `disqualified_at` cannot count twice.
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

/** And how many of that week's cohort have since converted. Empty weeks are filled. */
export async function leadsTrend(db: DbOrTx, weeks = 8): Promise<LeadsTrendPoint[]> {
  // The team's week start on the business calendar, not the container's.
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
    /** Never summed across currencies. Empty when the pipeline has no open deals. */
    values: Array<{ currency: string; valueCentimes: string }>;
  }>;
  /** Midnight starting the business week this was read in. */
  weekStart: Date;
  /**
   * Every day of this business week is present, a quiet one as 0. A past day that still has tasks is overdue
   * work.
   */
  days: Array<{ date: string; open: number }>;
  /** Due before this week began. */
  overdueEarlier: number;
  /** This week so far, and the same span of last week. */
  done: { thisWeek: number; lastWeek: number };
  /** This week so far and the same span of last week, counted by {@link callActivity} as Reports does. */
  calls: {
    thisWeek: { dials: number; connected: number; meetingsBooked: number };
    lastWeek: { dials: number; connected: number; meetingsBooked: number };
  };
  /**
   * In pipeline order, won and lost left out, empty working stages kept. Only pipelines holding one of the
   * reader's deals.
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

/** The whole team when userId is undefined. */
export async function myWeek(
  db: DbOrTx,
  userId: string | undefined,
  now: Date = new Date(),
): Promise<MyWeek> {
  // One clock for the whole page: reading "now" half from the app and half from Postgres lands a task due on
  // the boundary in one figure and not the one beside it.
  const zone = businessTimeZone();
  const weekStart = businessWeekStart(now, zone);
  // Eight days on is always inside next week, whatever a DST change did to the length of this one.
  const weekEnd = businessWeekStart(new Date(weekStart.getTime() + 8 * 86_400_000), zone);
  const lastWeekStart = businessWeekStart(new Date(weekStart.getTime() - 86_400_000), zone);
  // The same stretch of last week, not the whole of it.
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
    // Grouped on the business-zone date, so a task due at 23:30 lands on its own day, not UTC's.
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
    // Dials are outbound: inbound is not a dial.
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
    // A pipeline with no open deals still arrives (LEFT JOIN) with a null currency: that is no values, not a
    // currency.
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

import { callActivity, type CallActivity } from "./activity";
export { callActivity, recentCalls, recentMeetings } from "./activity";
