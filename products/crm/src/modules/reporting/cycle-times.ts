import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { validAudit } from "@/modules/leads/progression-sql";
import { stageLabel } from "@/modules/leads/stage-labels";
import { listPipelinesWithStages } from "@/modules/pipelines/service";
import { getSettings } from "@/modules/settings/registry";
import { LEGACY_DISCOVERY_KEY, STAGE_KEY } from "@/modules/leads/stage-roles";

/**
 * The clock starts when the lead behind an opportunity entered Discovery booked (else Discovery sat, else
 * the opportunity's opening) and stops when it closed. Each step adds up every visit. Time spent anywhere
 * else is in the total and in no step, so the steps need not add up to it. Read from the audit trail
 * through `validAudit`, which drops undone and mistaken moves. Days are 24 hours each.
 */

const DAY_MS = 86_400_000;

/** `discovery` is an older name for Discovery booked. */
const LEAD_STEP: Record<string, string> = {
  [LEGACY_DISCOVERY_KEY]: "discovery_booked",
  [STAGE_KEY.meeting_booked]: "discovery_booked",
  [STAGE_KEY.meeting_held]: "discovery_sat",
};
/** In order, by the status each is held in. */
const DISCOVERY_STEPS = [
  { key: "discovery_booked", status: STAGE_KEY.meeting_booked },
  { key: "discovery_sat", status: STAGE_KEY.meeting_held },
] as const;

export type CycleStart = "discovery_booked" | "discovery_sat" | "opened";

/** Oldest first, with `validAudit`'s verdict. */
interface Move {
  at: Date;
  from: string | null;
  to: string | null;
  valid: boolean;
}

interface Visit {
  key: string;
  at: Date;
}

/**
 * Oldest first: where it was created (the first move's `from`, read off every move, since an undone first
 * move still left from there), then every move that stands. When the trail does not end where the record
 * is, the record is right and it got there at `currentSince`.
 */
function visitsOf(input: { createdAt: Date; moves: readonly Move[]; current: string; currentSince?: Date | null }): Visit[] {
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
  /** Or when the lead was decided; null while it runs. */
  endedAt: Date | null;
  totalMs: number;
  /** Only steps reached since the start. */
  stepMs: Map<string, number>;
  /** null once ended or while it sits outside the steps. */
  current: { key: string; since: Date } | null;
}

/**
 * Null for a lead that has not reached a step yet, and for an opportunity that closed no later than it
 * opened: history with no opening day (`importDealsCsv`), whose cycle is unknown, not zero.
 */
function cycleOf(input: {
  /** By lead status. */
  lead?: readonly Visit[];
  /** By stage id. */
  deal?: { visits: readonly Visit[]; openedAt: Date };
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

/** To one decimal. */
const toDays = (ms: number): number => Math.round((ms / DAY_MS) * 10) / 10;

/** One decimal under 10, whole from there. */
export const formatDays = (days: number): string => (days < 10 ? days.toFixed(1) : String(Math.round(days)));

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

/** The one its From-lead card names (`getLeadByQualifiedDeal`). */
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

/** The instance's own words, else the defaults. */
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
  /** In journey order; the current one counts up to now. */
  steps: Array<{ key: string; label: string; days: number; current: boolean }>;
}

/**
 * A lead's own steps, then its opportunity's once converted. Null for a lead that has not reached
 * Discovery booked or sat and has no opportunity.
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
