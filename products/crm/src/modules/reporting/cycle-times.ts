import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { companyLogo } from "@/modules/brand-kit/logo";
import { validAudit } from "@/modules/leads/progression-sql";
import { stageLabel } from "@/modules/leads/stage-labels";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { getSettings } from "@/modules/settings/registry";
import { isTestDeal } from "@/modules/test-records/service";
import { LEGACY_DISCOVERY_KEY, STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * The sales cycle in days (Bastian: "a time tracker that tracks the
 * amount of time spent in each stage and the total time from discovery booked
 * to closed", won and lost apart).
 *
 * The clock starts when the lead behind an opportunity entered Discovery
 * booked (else Discovery sat, else the opportunity's opening, which is where
 * one with no lead or no discovery behind it starts) and stops when the
 * opportunity closed. In between, each step holds the time the record spent
 * in it, every visit added up: the lead's Discovery booked and Discovery sat,
 * then each open stage of the opportunity's pipeline. Time spent anywhere
 * else (back at Contacted after a no-show, say) is in the total and in no
 * step, so the steps need not add up to it.
 *
 * Where it has been is the audit trail the reports trust: `lead.stage_changed`
 * (and the converted and disqualified moves) and `deal.stage_changed`, without
 * the moves `validAudit` drops (undone within a minute, or marked a mistake).
 * Days are calendar days, 24 hours each.
 */

const DAY_MS = 86_400_000;

/** A lead status as the step it is; `discovery` is Discovery booked's name before migration 0016. */
const LEAD_STEP: Record<string, string> = {
  [LEGACY_DISCOVERY_KEY]: "discovery_booked",
  [STAGE_KEY.meeting_booked]: "discovery_booked",
  [STAGE_KEY.meeting_held]: "discovery_sat",
};
/** The lead's two steps, in order, by the status each is held in. */
const DISCOVERY_STEPS = [
  { key: "discovery_booked", status: STAGE_KEY.meeting_booked },
  { key: "discovery_sat", status: STAGE_KEY.meeting_held },
] as const;

/** Where a cycle's clock started. */
export type CycleStart = "discovery_booked" | "discovery_sat" | "opened";

/** One stage move from the audit trail, oldest first, with `validAudit`'s verdict. */
export interface Move {
  at: Date;
  from: string | null;
  to: string | null;
  valid: boolean;
}

/** The record entered `key` at `at`. */
interface Visit {
  key: string;
  at: Date;
}

/**
 * Where a record has been, oldest first: where it was created (the first
 * move's `from`, read off every move, since an undone first move still left
 * from there), then every move that stands. When the trail does not end where
 * the record is, the record is right and it got there at `currentSince`.
 */
export function visitsOf(input: { createdAt: Date; moves: readonly Move[]; current: string; currentSince?: Date | null }): Visit[] {
  const visits: Visit[] = [{ key: input.moves[0]?.from ?? input.current, at: input.createdAt }];
  for (const move of input.moves) if (move.valid && move.to) visits.push({ key: move.to, at: move.at });
  const last = visits[visits.length - 1]!;
  if (last.key !== input.current) {
    visits.push({ key: input.current, at: input.currentSince && input.currentSince > last.at ? input.currentSince : last.at });
  }
  return visits;
}

interface Cycle {
  start: CycleStart;
  startedAt: Date;
  /** When it closed (or the lead was decided); null while it runs. */
  endedAt: Date | null;
  totalMs: number;
  /** Every step reached since the start, and the time spent in it over every visit. */
  stepMs: Map<string, number>;
  /** The step it sits in now and since when; null once ended or while it sits outside the steps. */
  current: { key: string; since: Date } | null;
}

/**
 * One record's cycle: the lead's visits up to the opportunity's opening, then
 * the opportunity's. Null for a lead that has not reached a step yet, and for
 * an opportunity that closed no later than it opened: history brought in with
 * no day it opened (`importDealsCsv`), whose cycle is unknown, not zero.
 */
export function cycleOf(input: {
  /** By lead status. */
  lead?: readonly Visit[];
  /** By stage id. */
  deal?: { visits: readonly Visit[]; openedAt: Date };
  /** Whether a stage id is a step: the pipeline's open stages. */
  isStage: (key: string) => boolean;
  endedAt?: Date | null;
  now: Date;
}): Cycle | null {
  const { deal } = input;
  if (deal && input.endedAt && input.endedAt <= deal.openedAt) return null;
  const timeline: Visit[] = [
    ...(input.lead ?? [])
      // A lead marked sat in the same moment it was converted still sat.
      .filter((visit) => !deal || visit.at <= deal.openedAt)
      .map((visit) => ({ key: LEAD_STEP[visit.key] ?? `lead:${visit.key}`, at: visit.at })),
    ...(deal?.visits ?? []),
  ];
  const isStep = (key: string) => key === "discovery_booked" || key === "discovery_sat" || input.isStage(key);
  const first = timeline.find((visit) => isStep(visit.key));
  if (!first && !deal) return null;
  const startedAt = first?.at ?? deal!.openedAt;
  const start: CycleStart = first?.key === "discovery_booked" || first?.key === "discovery_sat" ? first.key : "opened";
  const end = (input.endedAt ?? input.now).getTime();

  const stepMs = new Map<string, number>();
  timeline.forEach((visit, i) => {
    // Nothing before the first step is a step, so the clock never runs backwards.
    if (!isStep(visit.key)) return;
    const until = Math.min(timeline[i + 1]?.at.getTime() ?? end, end);
    stepMs.set(visit.key, (stepMs.get(visit.key) ?? 0) + Math.max(0, until - visit.at.getTime()));
  });
  const last = timeline[timeline.length - 1];
  return {
    start,
    startedAt,
    endedAt: input.endedAt ?? null,
    totalMs: Math.max(0, end - startedAt.getTime()),
    stepMs,
    current: !input.endedAt && last && isStep(last.key) ? { key: last.key, since: last.at } : null,
  };
}

/** Days to one decimal. */
export const toDays = (ms: number): number => Math.round((ms / DAY_MS) * 10) / 10;

/** As the screens show days: one decimal under 10, whole from there. */
export const formatDays = (days: number): string => (days < 10 ? days.toFixed(1) : String(Math.round(days)));

export interface DayStats {
  count: number;
  avgDays: number | null;
  medianDays: number | null;
}

export function dayStats(ms: readonly number[]): DayStats {
  if (ms.length === 0) return { count: 0, avgDays: null, medianDays: null };
  const sorted = [...ms].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const median = sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
  return { count: ms.length, avgDays: toDays(ms.reduce((a, b) => a + b, 0) / ms.length), medianDays: toDays(median) };
}

interface DealRow {
  id: string;
  title: string;
  status: "open" | "won" | "lost";
  pipelineId: string;
  stageId: string;
  createdAt: Date;
  stageEnteredAt: Date;
  closedAt: Date | null;
  companyName: string | null;
  brandKit: unknown;
  ownerName: string | null;
}

interface LeadRow {
  id: string;
  dealId: string | null;
  status: string;
  createdAt: Date;
}

type Raw = Record<string, unknown>;
const rowsOf = (result: unknown) => result as unknown as Raw[];
const str = (value: unknown) => (typeof value === "string" ? value : null);
const date = (value: unknown) => (value == null ? null : new Date(String(value)));
const inList = (ids: readonly string[]) => sql.join(ids.map((id) => sql`${id}`), sql`, `);

async function dealRows(db: DbOrTx, where: SQL): Promise<DealRow[]> {
  const rows = await db.execute(sql`
    SELECT d.id, d.title, d.status, d.pipeline_id, d.stage_id, d.created_at, d.stage_entered_at,
           CASE d.status WHEN 'won' THEN d.won_at WHEN 'lost' THEN d.lost_at END AS closed_at,
           co.name AS company_name, co.brand_kit, u.name AS owner_name
      FROM deals d
      LEFT JOIN companies co ON co.id = d.company_id
      LEFT JOIN users u ON u.id = d.owner_id
     WHERE ${where}`);
  return rowsOf(rows).map((r) => ({
    id: String(r.id),
    title: String(r.title),
    status: r.status as DealRow["status"],
    pipelineId: String(r.pipeline_id),
    stageId: String(r.stage_id),
    createdAt: date(r.created_at)!,
    stageEnteredAt: date(r.stage_entered_at)!,
    closedAt: date(r.closed_at),
    companyName: str(r.company_name),
    brandKit: r.brand_kit,
    ownerName: str(r.owner_name),
  }));
}

/** The lead each opportunity was converted from: the one its From-lead card names (`getLeadByQualifiedDeal`). */
async function originLeads(db: DbOrTx, dealIds: readonly string[]): Promise<LeadRow[]> {
  if (dealIds.length === 0) return [];
  const rows = await db.execute(sql`
    SELECT DISTINCT ON (l.qualified_deal_id) l.id, l.qualified_deal_id, l.status, l.created_at
      FROM leads l
     WHERE l.qualified_deal_id IN (${inList(dealIds)})
       AND NOT EXISTS (SELECT 1 FROM deal_contacts dc WHERE dc.deal_id = l.qualified_deal_id AND dc.lead_id = l.id)
     ORDER BY l.qualified_deal_id, l.created_at`);
  return rowsOf(rows).map(leadOf);
}

const leadOf = (r: Raw): LeadRow => ({ id: String(r.id), dealId: str(r.qualified_deal_id), status: String(r.status), createdAt: date(r.created_at)! });

/** Every stage move of these records, oldest first, keyed by record id. */
async function movesOf(db: DbOrTx, dealIds: readonly string[], leadIds: readonly string[]): Promise<Map<string, Move[]>> {
  const out = new Map<string, Move[]>();
  if (dealIds.length + leadIds.length === 0) return out;
  const rows = await db.execute(sql`
    SELECT a.entity_id, a.created_at,
           coalesce(a.before->>'stageId', a.before->>'status') AS from_key,
           coalesce(a.after->>'stageId', a.after->>'status') AS to_key,
           (${validAudit("a")}) AS valid
      FROM audit_events a
     WHERE ${sql.join(
       [
         dealIds.length > 0 ? sql`(a.entity_type = 'deal' AND a.action = 'deal.stage_changed' AND a.entity_id IN (${inList(dealIds)}))` : null,
         leadIds.length > 0
           ? sql`(a.entity_type = 'lead' AND a.action IN ('lead.stage_changed', 'lead.converted', 'lead.disqualified') AND a.entity_id IN (${inList(leadIds)}))`
           : null,
       ].filter((part): part is SQL => part !== null),
       sql` OR `,
     )}
     -- created_at alone is not a total order: one transaction writes several rows at one now().
     ORDER BY a.created_at, a.id`);
  for (const r of rowsOf(rows)) {
    const id = String(r.entity_id);
    const list = out.get(id) ?? [];
    list.push({ at: date(r.created_at)!, from: str(r.from_key), to: str(r.to_key), valid: r.valid === true });
    out.set(id, list);
  }
  return out;
}

type Pipelines = Awaited<ReturnType<typeof listPipelinesWithStages>>;

/** A deal (with the lead behind it, if any) or a lead alone, as its cycle. */
function cycleFor(input: { deal?: DealRow; lead?: LeadRow; moves: Map<string, Move[]>; openStages: Set<string>; now: Date }): Cycle | null {
  const { deal, lead, moves, now } = input;
  const leadVisits = lead && visitsOf({ createdAt: lead.createdAt, moves: moves.get(lead.id) ?? [], current: lead.status });
  const endedAt = deal
    ? deal.status === "open" ? null : (deal.closedAt ?? deal.stageEnteredAt)
    : lead && (lead.status === STAGE_KEY.converted || lead.status === STAGE_KEY.disqualified) ? leadVisits![leadVisits!.length - 1]!.at : null;
  return cycleOf({
    lead: leadVisits,
    deal: deal && {
      openedAt: deal.createdAt,
      visits: visitsOf({ createdAt: deal.createdAt, moves: moves.get(deal.id) ?? [], current: deal.stageId, currentSince: deal.stageEnteredAt }),
    },
    isStage: (key) => input.openStages.has(key),
    endedAt,
    now,
  });
}

const openStagesOf = (pipelines: Pipelines) =>
  new Set(pipelines.flatMap((p) => p.stages.filter((s) => !s.isWon && !s.isLost).map((s) => s.id)));

/** The words for the lead's two steps: the instance's own, else the defaults. */
async function discoveryLabels(db: DbOrTx): Promise<Record<string, string>> {
  const { leadStageLabels } = await getSettings(db);
  return Object.fromEntries(DISCOVERY_STEPS.map((s) => [s.key, stageLabel(leadStageLabels, s.status)]));
}

export interface RecordCycle {
  start: CycleStart;
  startedAt: Date;
  endedAt: Date | null;
  outcome: "won" | "lost" | null;
  totalDays: number;
  /** Each step reached, in journey order, with the days spent in it; the current one counts up to now. */
  steps: Array<{ key: string; label: string; days: number; current: boolean }>;
}

/**
 * An opportunity's cycle (from the lead it was converted from), or a lead's:
 * its own steps, then its opportunity's once converted. Null for a lead that
 * has not reached Discovery booked or sat and has no opportunity.
 */
export async function recordCycleTimes(
  db: DbOrTx,
  target: { dealId: string } | { leadId: string },
  now: Date = new Date(),
): Promise<RecordCycle | null> {
  let lead: LeadRow | undefined;
  let deal: DealRow | undefined;
  if ("leadId" in target) {
    const rows = await db.execute(sql`SELECT id, qualified_deal_id, status, created_at FROM leads WHERE id = ${target.leadId}`);
    lead = rowsOf(rows).map(leadOf)[0];
    if (!lead) return null;
    if (lead.dealId) [deal] = await dealRows(db, sql`d.id = ${lead.dealId}`);
  } else {
    [deal] = await dealRows(db, sql`d.id = ${target.dealId}`);
    if (!deal) return null;
    [lead] = await originLeads(db, [deal.id]);
  }
  const [moves, pipelines, labels] = await Promise.all([
    movesOf(db, deal ? [deal.id] : [], lead ? [lead.id] : []),
    listPipelinesWithStages(db),
    discoveryLabels(db),
  ]);
  const cycle = cycleFor({ deal, lead, moves, openStages: openStagesOf(pipelines), now });
  if (!cycle) return null;
  const stages = pipelines.find((p) => p.id === deal?.pipelineId)?.stages ?? [];
  const order = [...DISCOVERY_STEPS.map((s) => ({ key: s.key, label: labels[s.key]! })), ...stages.map((s) => ({ key: s.id, label: s.name }))];
  return {
    start: cycle.start,
    startedAt: cycle.startedAt,
    endedAt: cycle.endedAt,
    outcome: deal && deal.status !== "open" ? deal.status : null,
    totalDays: toDays(cycle.totalMs),
    steps: order
      .filter((step) => cycle.stepMs.has(step.key))
      .map((step) => ({ ...step, days: toDays(cycle.stepMs.get(step.key)!), current: cycle.current?.key === step.key })),
  };
}

export interface CycleStep {
  /** `discovery_booked`, `discovery_sat`, or a stage id. */
  key: string;
  label: string;
  /** The pipeline a stage belongs to; null for the lead's two steps. */
  pipeline: string | null;
  won: DayStats;
  lost: DayStats;
}

export interface ClosedCycle {
  dealId: string;
  title: string;
  companyName: string | null;
  companyLogo: string | null;
  ownerName: string | null;
  outcome: "won" | "lost";
  closedAt: Date;
  start: CycleStart;
  startedAt: Date;
  totalDays: number;
  /** Days in each step it reached, by step key. */
  steps: Record<string, number>;
}

export interface OpenCycle {
  dealId: string;
  title: string;
  companyName: string | null;
  companyLogo: string | null;
  ownerName: string | null;
  stageId: string;
  stage: string;
  pipeline: string;
  /** Days since it entered the stage it is in. */
  inStageDays: number;
  /** The median days opportunities closed in the dates spent in that stage; null when none of them reached it. */
  usualDays: number | null;
  start: CycleStart;
  /** Days from its start to now. */
  cycleDays: number;
}

export interface SalesCycleTimes {
  from: Date;
  to: Date;
  /** Start to close, over the opportunities closed in the dates. `fromOpening` of them had no discovery behind them. */
  won: DayStats & { fromOpening: number };
  lost: DayStats & { fromOpening: number };
  /** The lead's two steps, then each pipeline's open stages in order. */
  steps: CycleStep[];
  /** Closed in the dates, latest first. */
  closed: ClosedCycle[];
  /** Open now, the longest in its stage first. */
  open: OpenCycle[];
}

/** Opportunities closed in [from, to), won and lost apart, and every open one now. Test records are left out. */
export async function salesCycleTimes(db: DbOrTx, window: { from: Date; to: Date }, now: Date = new Date()): Promise<SalesCycleTimes> {
  const from = sql`${window.from.toISOString()}::timestamptz`;
  const to = sql`${window.to.toISOString()}::timestamptz`;
  const deals = await dealRows(
    db,
    sql`NOT ${isTestDeal(sql`d.id`)} AND (d.status = 'open'
      OR (d.status = 'won' AND d.won_at >= ${from} AND d.won_at < ${to})
      OR (d.status = 'lost' AND d.lost_at >= ${from} AND d.lost_at < ${to}))`,
  );
  const leads = await originLeads(db, deals.map((d) => d.id));
  const [moves, pipelines, labels] = await Promise.all([
    movesOf(db, deals.map((d) => d.id), leads.map((l) => l.id)),
    listPipelinesWithStages(db),
    discoveryLabels(db),
  ]);
  const openStages = openStagesOf(pipelines);
  const leadOfDeal = new Map(leads.map((l) => [l.dealId, l]));
  const stageOf = new Map(pipelines.flatMap((p) => p.stages.map((s) => [s.id, { name: s.name, pipeline: p.name }] as const)));
  const cycles = deals.flatMap((deal) => {
    const cycle = cycleFor({ deal, lead: leadOfDeal.get(deal.id), moves, openStages, now });
    return cycle ? [{ deal, cycle }] : [];
  });
  const face = (deal: DealRow) => ({
    dealId: deal.id,
    title: deal.title,
    companyName: deal.companyName,
    companyLogo: companyLogo(deal.brandKit),
    ownerName: deal.ownerName,
  });

  const closed = cycles.filter(({ deal }) => deal.status !== "open");
  const of = (outcome: "won" | "lost") => closed.filter(({ deal }) => deal.status === outcome).map(({ cycle }) => cycle);
  const total = (outcome: "won" | "lost") => ({
    ...dayStats(of(outcome).map((c) => c.totalMs)),
    fromOpening: of(outcome).filter((c) => c.start === "opened").length,
  });
  const inStep = (outcome: "won" | "lost", key: string) => dayStats(of(outcome).flatMap((c) => (c.stepMs.has(key) ? [c.stepMs.get(key)!] : [])));
  const usual = (key: string) => dayStats(closed.flatMap(({ cycle }) => (cycle.stepMs.has(key) ? [cycle.stepMs.get(key)!] : []))).medianDays;

  // A pipeline's stages are rows only where it has an opportunity here.
  const used = new Set(cycles.map(({ deal }) => deal.pipelineId));
  const steps: CycleStep[] = [
    ...DISCOVERY_STEPS.map((s) => ({ key: s.key, label: labels[s.key]!, pipeline: null })),
    ...pipelines
      .filter((p) => used.has(p.id))
      .flatMap((p) => p.stages.filter((s) => openStages.has(s.id)).map((s) => ({ key: s.id, label: s.name, pipeline: p.name }))),
  ].map((step) => ({ ...step, won: inStep("won", step.key), lost: inStep("lost", step.key) }));

  return {
    from: window.from,
    to: window.to,
    won: total("won"),
    lost: total("lost"),
    steps,
    closed: closed
      .map(({ deal, cycle }) => ({
        ...face(deal),
        outcome: deal.status as "won" | "lost",
        closedAt: cycle.endedAt!,
        start: cycle.start,
        startedAt: cycle.startedAt,
        totalDays: toDays(cycle.totalMs),
        steps: Object.fromEntries([...cycle.stepMs].map(([key, ms]) => [key, toDays(ms)])),
      }))
      .sort((a, b) => b.closedAt.getTime() - a.closedAt.getTime()),
    open: cycles
      .filter(({ deal }) => deal.status === "open")
      .map(({ deal, cycle }) => {
        const since = cycle.current?.key === deal.stageId ? cycle.current.since : deal.stageEnteredAt;
        return {
          ...face(deal),
          stageId: deal.stageId,
          stage: stageOf.get(deal.stageId)?.name ?? deal.stageId,
          pipeline: stageOf.get(deal.stageId)?.pipeline ?? "",
          inStageMs: now.getTime() - since.getTime(),
          usualDays: usual(deal.stageId),
          start: cycle.start,
          cycleDays: toDays(cycle.totalMs),
        };
      })
      .sort((a, b) => b.inStageMs - a.inStageMs)
      .map(({ inStageMs, ...row }) => ({ ...row, inStageDays: toDays(Math.max(0, inStageMs)) })),
  };
}
