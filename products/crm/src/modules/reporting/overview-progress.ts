import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { LEAD_INVENTORY_STAGES, type LeadInventoryStage } from "@/modules/leads/inventory";
import { leadInventoryStageSql, leadRegionKey } from "@/modules/leads/inventory-sql";
import { validAudit } from "@/modules/leads/progression-sql";
import { leadSourceKey } from "@/modules/leads/repository";
import { stageLabel, type LeadStageLabels } from "@/modules/leads/stage-labels";
import { meetingKey } from "@/modules/meetings/rules";
import { isTestCompany, isTestDeal, isTestLead } from "@/modules/test-records/service";
import { countryOf } from "@/modules/data-model/geo";
import { inCountries, ownedBy, type Owners } from "./owners";
import { STAGE_KEY } from "@/modules/leads/stage-roles";
import { stageSql } from "@/modules/leads/stage-sql";

/**
 * Cumulative: a record counts at every stage it reached in the dates. Distinct: once, at the last stage it
 * reached there. Either way only what happened in the dates counts.
 */
export const COUNT_MODES = ["cumulative", "distinct"] as const;
export type CountMode = (typeof COUNT_MODES)[number];

/** The instance's label, else the catalogue's; no-show is a meeting outcome, not a status. */
export function overviewStageWord(labels: LeadStageLabels, key: string, catalogue?: (slug: string) => string): string {
  return key === "no_show" ? "No-show" : stageLabel(labels, key, (slug) => slug === STAGE_KEY.attempted ? "Rung / reached out" : catalogue?.(slug) ?? "");
}

/**
 * `kind`: 0 a record of the stage itself, 1 a stage only implied (the one a move left, or one a later step
 * fills in), 2 the stage it is at now.
 */
interface StageEvent { step: string; at: Date; kind: number }

/**
 * A stage's own records count as they are. An implied one counts once, at the first time it was implied,
 * and only when nothing recorded it by then. Where the record stands now dates a stage only when nothing
 * else does. A rung of `ladder` implies the rungs before it.
 */
function stageTimes(events: readonly StageEvent[], ladder: readonly string[] = []): Map<string, Date[]> {
  const own = new Map<string, Date[]>(), implied = new Map<string, Date>(), now = new Map<string, Date>();
  const note = (step: string, at: Date, kind: number) => {
    if (kind === 0) own.set(step, [...(own.get(step) ?? []), at]);
    else {
      const first = kind === 1 ? implied : now;
      if (!first.has(step) || at < first.get(step)!) first.set(step, at);
    }
  };
  for (const e of events) {
    note(e.step, e.at, e.kind);
    for (const lower of ladder.slice(0, Math.max(ladder.indexOf(e.step), 0))) note(lower, e.at, Math.max(e.kind, 1));
  }
  const times = new Map<string, Date[]>();
  for (const step of new Set([...own.keys(), ...implied.keys(), ...now.keys()])) {
    const list = [...(own.get(step) ?? [])];
    const first = implied.get(step);
    if (first && !list.some((t) => t <= first)) list.push(first);
    if (list.length === 0) list.push(now.get(step)!);
    times.set(step, list);
  }
  return times;
}

/**
 * In [from, to), each with the last time it was reached there: all of them, or only the last one, a tie
 * going to the later stage in `order`.
 */
function stagesIn(
  times: ReadonlyMap<string, Date[]>,
  window: { from: Date; to: Date },
  mode: CountMode,
  order: readonly string[],
): Map<string, Date> {
  const hit = new Map<string, Date>();
  for (const [step, list] of times) {
    const inside = list.filter((t) => t >= window.from && t < window.to).map(Number);
    if (inside.length) hit.set(step, new Date(Math.max(...inside)));
  }
  if (mode === "cumulative" || hit.size < 2) return hit;
  const [last] = [...hit].sort(([a, x], [b, y]) => y.getTime() - x.getTime() || order.indexOf(b) - order.indexOf(a));
  return new Map([last!]);
}

const asDate = (value: unknown) => new Date(value as string | Date);
const person = (alias: string) => sql.raw(`NULLIF(trim(concat_ws(' ', ${alias}.first_name, ${alias}.last_name)), '')`);

/** A sat discovery was booked, a booking was a contact. */
const LEAD_LADDER = [STAGE_KEY.attempted, STAGE_KEY.reached, STAGE_KEY.meeting_booked, STAGE_KEY.meeting_held] as const;

export interface LeadInPeriod {
  id: string;
  name: string;
  /** As the Leads card buckets it. */
  stage: LeadInventoryStage;
  source: string;
  sourceLabel: string | null;
  region: string;
  /** By `mode`, with when it last reached each there. */
  steps: Map<LeadInventoryStage, Date>;
  /** Counted both ways: every stage reached, and only the last. */
  cumulative: Map<LeadInventoryStage, Date>;
  distinct: Map<LeadInventoryStage, Date>;
  /** Whatever the period. */
  toDate: Map<LeadInventoryStage, Date>;
  /**
   * Converted counts opportunities: false when an earlier lead was converted into the same one, or the
   * opportunity is a test or was deleted.
   */
  countsConverted: boolean;
  company: string | null;
  /**
   * The meetings (`meetingKey`) behind its Discovery booked and Discovery sat in the period. A step no
   * meeting records (a move by hand) is a meeting of its own.
   */
  meetings: Map<LeadInventoryStage, string[]>;
}

/** By the time that dates it. */
const MEETING_STEPS = [
  [STAGE_KEY.meeting_booked, "bookedAt", null],
  [STAGE_KEY.meeting_held, "scheduledAt", "sat"],
] as const;

/**
 * Every real lead, tests left out. Its evidence: its creation, its audited moves (mistakes and corrections
 * left out, as `leadReachedStagesSql` does), the milestone log, and its discovery meetings. Only the first
 * lead converted into a real opportunity reaches Converted. Reads every lead and sorts in memory, fine at
 * thousands.
 */
export async function leadsInPeriod(
  db: DbOrTx,
  input: { from: Date; to: Date; ownerId?: string; mode: CountMode },
): Promise<LeadInPeriod[]> {
  const owner = input.ownerId ? sql`l.owner_id = ${input.ownerId}` : sql`TRUE`;
  const [leads, events, meetingRows] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`
      SELECT l.id, ${leadInventoryStageSql(sql`l.id`, sql`l.status`)} AS stage,
        coalesce(${leadSourceKey(sql`l.lead_source`)}, '-') AS source, nullif(btrim(l.lead_source), '') AS source_label,
        ${leadRegionKey(sql`l.location`)} AS region, COALESCE(${person("ct")}, co.name, l.id) AS name, co.name AS company,
        CASE WHEN NOT ${isTestDeal(sql`l.qualified_deal_id`)} THEN l.qualified_deal_id END AS deal_id
      FROM leads l
      LEFT JOIN contacts ct ON ct.id = l.contact_id
      LEFT JOIN companies co ON co.id = COALESCE(l.company_id, ct.company_id)
      WHERE NOT ${isTestLead(sql`l.id`)} AND ${owner}
      ORDER BY l.id`),
    db.execute<Record<string, unknown>>(sql`
      WITH l AS (
        SELECT l.id, l.status::text AS status, l.created_at, l.qualified_at, l.disqualified_at, l.discovery_completed_at
        FROM leads l WHERE NOT ${isTestLead(sql`l.id`)} AND ${owner}
      ), moves AS (
        SELECT a.entity_id AS lead_id, a.before->>'status' AS left_status, a.after->>'status' AS status, a.created_at AS at
        FROM audit_events a JOIN l ON l.id = a.entity_id
        WHERE a.entity_type = 'lead' AND a.action IN ('lead.stage_changed', 'lead.converted', 'lead.disqualified')
          AND ${validAudit("a")} AND a.after->>'earlierMoveMistake' IS DISTINCT FROM 'true'
      )
      SELECT id AS lead_id, ${stageSql("start")} AS step, created_at AS at, 0 AS kind FROM l
      -- A step the milestone log or a meeting dates (when it really happened:
      -- a booking when it was agreed) is not dated again by the move that
      -- recorded it, such as the calendar's move days after the invite.
      UNION ALL SELECT lead_id, status, at, CASE WHEN EXISTS (
          SELECT 1 FROM pipeline_milestones pm WHERE pm.lead_id = moves.lead_id AND pm.voided_at IS NULL AND pm.proof <> 'filled_in'
            AND pm.step = CASE status WHEN ${stageSql("meeting_held")} THEN 'discovery_sat' WHEN ${stageSql("converted")} THEN 'opportunity' ELSE status END)
        OR EXISTS (SELECT 1 FROM discovery_meetings dm WHERE dm.lead_id = moves.lead_id
            AND (status = ${stageSql("meeting_booked")} OR (status = ${stageSql("meeting_held")} AND dm.outcome = 'sat')))
        THEN 1 ELSE 0 END FROM moves WHERE status IS NOT NULL
      UNION ALL SELECT lead_id, left_status, at, 1 FROM moves WHERE left_status IS NOT NULL
      UNION ALL
      SELECT m.lead_id, CASE m.step WHEN 'discovery_sat' THEN ${stageSql("meeting_held")} WHEN 'opportunity' THEN ${stageSql("converted")} ELSE m.step END,
        m.happened_at, CASE WHEN m.proof = 'filled_in' THEN 1 ELSE 0 END
      FROM pipeline_milestones m JOIN l ON l.id = m.lead_id
      WHERE m.voided_at IS NULL AND m.step IN ('outreach_attempted', 'contacted', 'discovery_booked', 'discovery_sat', 'opportunity')
      UNION ALL SELECT dm.lead_id, ${stageSql("meeting_booked")}, dm.booked_at, 0 FROM discovery_meetings dm JOIN l ON l.id = dm.lead_id
      UNION ALL
      SELECT dm.lead_id, CASE dm.outcome WHEN 'sat' THEN ${stageSql("meeting_held")} ELSE 'no_show' END, dm.scheduled_at, 0
      FROM discovery_meetings dm JOIN l ON l.id = dm.lead_id WHERE dm.outcome IN ('sat', 'no_show')
      UNION ALL
      SELECT id, status, COALESCE(CASE status WHEN ${stageSql("converted")} THEN qualified_at WHEN ${stageSql("disqualified")} THEN disqualified_at
        WHEN ${stageSql("meeting_held")} THEN discovery_completed_at END, created_at), 2 FROM l`),
    db.execute<Record<string, unknown>>(sql`
      SELECT dm.id, dm.lead_id, dm.google_event_id, dm.company_id, dm.scheduled_at, dm.booked_at, dm.outcome
      FROM discovery_meetings dm JOIN leads l ON l.id = dm.lead_id
      WHERE NOT ${isTestLead(sql`l.id`)} AND NOT ${isTestCompany(sql`dm.company_id`)} AND ${owner}`),
  ]);
  const stages: readonly string[] = LEAD_INVENTORY_STAGES;
  const byLead = new Map<string, StageEvent[]>();
  for (const e of events) {
    if (!stages.includes(e.step as string)) continue;
    const id = e.lead_id as string;
    byLead.set(id, [...(byLead.get(id) ?? []), { step: e.step as string, at: asDate(e.at), kind: Number(e.kind) }]);
  }
  const times = new Map(leads.map((l) => [l.id as string, stageTimes(byLead.get(l.id as string) ?? [], LEAD_LADDER)]));
  // The lead converted into it first.
  const first = new Map<string, { id: string; at: number }>();
  for (const l of leads) {
    const id = l.id as string, deal = l.deal_id as string | null, at = times.get(id)!.get(STAGE_KEY.converted);
    if (!deal || !at) continue;
    const when = Math.min(...at.map(Number)), prior = first.get(deal);
    if (!prior || when < prior.at || (when === prior.at && id < prior.id)) first.set(deal, { id, at: when });
  }
  const meetingsOf = new Map<string, Map<LeadInventoryStage, string[]>>();
  for (const m of meetingRows) {
    const row = { id: m.id as string, googleEventId: (m.google_event_id as string | null) ?? null, companyId: (m.company_id as string | null) ?? null,
      scheduledAt: asDate(m.scheduled_at), bookedAt: asDate(m.booked_at) };
    const key = meetingKey(row), lead = m.lead_id as string;
    for (const [step, column, outcome] of MEETING_STEPS) {
      if ((outcome && m.outcome !== outcome) || row[column] < input.from || row[column] >= input.to) continue;
      const steps = meetingsOf.get(lead) ?? new Map<LeadInventoryStage, string[]>();
      steps.set(step, [...(steps.get(step) ?? []), key]);
      meetingsOf.set(lead, steps);
    }
  }
  const always = { from: new Date(-8.64e15), to: new Date(8.64e15) };
  return leads.map((l) => {
    const id = l.id as string, own = times.get(id)!, current = l.stage as LeadInventoryStage;
    const countsConverted = !!l.deal_id && first.get(l.deal_id as string)?.id === id;
    const reached = (window: { from: Date; to: Date }, mode: CountMode) => stagesIn(own, window, mode, stages) as Map<LeadInventoryStage, Date>;
    // Distinct reads every record: where the lead stands now when it got there in the dates (evidence times
    // can disagree by hours), else the last stage reached there. A person converted into an opportunity
    // counted already counts nowhere.
    const all = reached(input, "cumulative");
    let distinct = all.has(current) ? new Map([[current, all.get(current)!]]) : reached(input, "distinct");
    if (!countsConverted) {
      own.delete(STAGE_KEY.converted);
      if (distinct.has(STAGE_KEY.converted)) distinct = new Map();
    }
    const cumulative = reached(input, "cumulative");
    return {
      id,
      name: l.name as string,
      stage: l.stage as LeadInventoryStage,
      source: l.source as string,
      sourceLabel: (l.source_label as string | null) ?? null,
      region: l.region as string,
      steps: input.mode === "distinct" ? distinct : cumulative,
      cumulative, distinct,
      toDate: reached(always, "cumulative"),
      countsConverted,
      company: (l.company as string | null) ?? null,
      meetings: meetingsOf.get(id) ?? new Map(),
    };
  });
}

/** Its own, or the step itself when no meeting records it. */
function meetingsAt(lead: Pick<LeadInPeriod, "id" | "meetings">, step: LeadInventoryStage): string[] {
  return lead.meetings.get(step) ?? [`lead:${lead.id}`];
}

/**
 * Each meeting once however many people it had. Not the Overview's Meetings section, which counts by the
 * day they sit (`datedMeetings`), nor its booked line (`outreachBookings`).
 */
export function leadMeetings(leads: readonly LeadInPeriod[]) {
  const count = (step: LeadInventoryStage) =>
    new Set(leads.filter((lead) => lead.cumulative.has(step)).flatMap((lead) => meetingsAt(lead, step))).size;
  return { bookedAll: count(STAGE_KEY.meeting_booked), sat: count(STAGE_KEY.meeting_held) };
}

export interface StageMeta { id: string; name: string; slug: string; pipelineId: string; pipelineSlug: string; position: number; isWon: boolean; isLost: boolean }

export interface DealInPeriod {
  id: string;
  title: string;
  pipelineId: string;
  stageId: string;
  currency: string;
  value: string | null;
  added: boolean;
  /** Closed in the period, and still so. */
  won: boolean;
  lost: boolean;
  /** With when it last reached each there. */
  stages: Map<string, Date>;
  /** Oldest first. */
  moves: Array<{ id: string; at: Date; from: string | null; to: string }>;
  /** null at the start: not opened yet. */
  stageAtStart: string | null;
  stageAtEnd: string | null;
  createdAt: Date;
  openedIn: string;
}

/**
 * Every real opportunity, tests left out, from its creation and its audited stage moves (mistakes and
 * corrections left out). One record however many people were converted into it.
 */
export async function dealsInPeriod(
  db: DbOrTx,
  input: { from: Date; to: Date; ownerId?: Owners; mode: CountMode; country?: readonly string[] },
): Promise<{ deals: DealInPeriod[]; stages: Map<string, StageMeta> }> {
  // The rep's, and in the countries when some are named.
  const owner = sql`${ownedBy(sql`d.owner_id`, input.ownerId)} AND ${inCountries(() => countryOf("deal", "d"), input.country)}`;
  const [dealRows, moveRows, stageRows] = await Promise.all([
    db.execute<Record<string, unknown>>(sql`
      SELECT d.id, d.title, d.pipeline_id, d.stage_id, d.status::text AS status, d.currency, d.value_centimes::text AS value,
        d.created_at, d.stage_entered_at, d.won_at, d.lost_at
      FROM deals d WHERE NOT ${isTestDeal(sql`d.id`)} AND ${owner}`),
    db.execute<Record<string, unknown>>(sql`
      SELECT a.id, a.entity_id AS deal_id, a.created_at AS at, a.before->>'stageId' AS from_stage, a.after->>'stageId' AS to_stage
      FROM audit_events a JOIN deals d ON d.id = a.entity_id
      WHERE a.entity_type = 'deal' AND a.action = 'deal.stage_changed' AND a.after->>'stageId' IS NOT NULL
        AND ${validAudit("a")} AND a.after->>'earlierMoveMistake' IS DISTINCT FROM 'true'
        AND NOT ${isTestDeal(sql`d.id`)} AND ${owner}
      ORDER BY a.created_at, a.id`),
    db.execute<Record<string, unknown>>(sql`
      SELECT s.id, s.name, s.slug, s.pipeline_id, p.slug AS pipeline_slug, s.position, s.is_won, s.is_lost
      FROM pipeline_stages s JOIN pipelines p ON p.id = s.pipeline_id`),
  ]);
  const stages = new Map<string, StageMeta>(stageRows.map((s) => [s.id as string, {
    id: s.id as string, name: s.name as string, slug: s.slug as string, pipelineId: s.pipeline_id as string,
    pipelineSlug: s.pipeline_slug as string, position: Number(s.position), isWon: Boolean(s.is_won), isLost: Boolean(s.is_lost),
  }]));
  const open = (stageId: string | null) => !!stageId && !stages.get(stageId)?.isWon && !stages.get(stageId)?.isLost;
  const order = [...stages.values()].sort((a, b) => a.position - b.position).map((s) => s.id);
  const movesOf = new Map<string, Array<{ id: string; at: Date; from: string | null; to: string }>>();
  for (const m of moveRows) {
    const list = movesOf.get(m.deal_id as string) ?? [];
    list.push({ id: m.id as string, at: asDate(m.at), from: (m.from_stage as string | null) ?? null, to: m.to_stage as string });
    movesOf.set(m.deal_id as string, list);
  }
  const inside = (at: Date | null) => !!at && at >= input.from && at < input.to;
  const deals = dealRows.map((d) => {
    const moves = movesOf.get(d.id as string) ?? [];
    const createdAt = asDate(d.created_at);
    const openedIn = moves[0]?.from ?? (d.stage_id as string);
    const stageAt = (at: Date) => {
      const before = moves.filter((m) => m.at < at).at(-1);
      return before ? before.to : createdAt < at ? openedIn : null;
    };
    const events: StageEvent[] = [
      { step: openedIn, at: createdAt, kind: 0 },
      ...moves.flatMap((m) => [{ step: m.to, at: m.at, kind: 0 }, ...(m.from ? [{ step: m.from, at: m.at, kind: 1 }] : [])]),
      { step: d.stage_id as string, at: asDate(d.stage_entered_at), kind: 2 },
    ];
    return {
      id: d.id as string,
      title: d.title as string,
      pipelineId: d.pipeline_id as string,
      stageId: d.stage_id as string,
      currency: d.currency as string,
      value: (d.value as string | null) ?? null,
      added: inside(createdAt),
      won: d.status === "won" && inside(d.won_at ? asDate(d.won_at) : null),
      lost: d.status === "lost" && inside(d.lost_at ? asDate(d.lost_at) : null),
      stages: stagesIn(stageTimes(events), input, input.mode, order),
      moves: moves.filter((m) => inside(m.at) && open(m.to)),
      stageAtStart: stageAt(input.from),
      stageAtEnd: stageAt(input.to),
      createdAt,
      openedIn,
    };
  });
  return { deals, stages };
}

/**
 * Cumulative: every opportunity opened, and every move (one moved twice is two); Won and Fell off are
 * closes. Distinct: each opportunity in at most one of the four, closed first, then opened, then moved
 * from the stage it began the period in.
 */
export function movement(deal: DealInPeriod, mode: CountMode) {
  const closed = deal.won || deal.lost;
  const added = deal.added && (mode === "cumulative" || !closed);
  const moved = mode === "cumulative"
    ? deal.moves.length
    : !closed && !deal.added && deal.stageAtStart !== deal.stageAtEnd && deal.stageAtEnd !== null ? 1 : 0;
  return { added, moved };
}
