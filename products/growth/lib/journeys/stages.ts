import type { GrowthDeal, GrowthDealsResponse } from "@codefox/shared/contracts/growth-fennec.ts";
import { and, asc, inArray, isNull, lt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { fennecDealStageEntries, fennecStageNames } from "@/lib/db/schema";
import { HEAD } from "@/lib/brand/head";
import { newId } from "@/lib/ids";
import { FIELDS, type FieldDef } from "@/lib/audience/rules/fields";

/**
 * A stage entry is written in the same transaction as the deal. A re-read of the same page writes none, and neither
 * does an older copy of a deal (a full read crossing a newer one).
 */

/** A Fennec that predates them sends none, and nothing changes. */
export async function applyStageNames(tx: DbOrTx, answer: Pick<GrowthDealsResponse, "pipelines" | "leadStages">, now: Date): Promise<void> {
  const rows: Array<typeof fennecStageNames.$inferInsert> = [];
  for (const [at, p] of (answer.pipelines ?? []).entries()) {
    rows.push({ kind: "pipeline", id: p.id, pipelineId: null, name: p.name, position: at, archived: p.archived, seenAt: now });
    for (const s of p.stages) rows.push({ kind: "deal_stage", id: s.id, pipelineId: p.id, name: s.name, position: s.position, won: s.won, lost: s.lost, archived: s.archived || p.archived, seenAt: now });
  }
  for (const l of answer.leadStages ?? []) rows.push({ kind: "lead_stage", id: l.key, pipelineId: null, name: l.name, position: l.position, seenAt: now });
  if (!rows.length) return;
  await tx
    .insert(fennecStageNames)
    .values(rows)
    .onConflictDoUpdate({
      target: [fennecStageNames.kind, fennecStageNames.id],
      set: {
        pipelineId: sql`excluded.pipeline_id`,
        name: sql`excluded.name`,
        position: sql`excluded.position`,
        won: sql`excluded.won`,
        lost: sql`excluded.lost`,
        archived: sql`excluded.archived`,
        seenAt: sql`excluded.seen_at`,
        goneAt: null,
      },
    });
  // What a list that came no longer holds is gone from Fennec: no longer offered, its name kept. Fennec caps each list
  // (100 pipelines, 200 stages, 100 lead stages, live ones first), so past those limits archived ones are marked gone
  // too, which is harmless.
  const kinds = [...(answer.pipelines ? (["pipeline", "deal_stage"] as const) : []), ...(answer.leadStages ? (["lead_stage"] as const) : [])];
  if (kinds.length) {
    await tx
      .update(fennecStageNames)
      .set({ goneAt: now })
      .where(and(inArray(fennecStageNames.kind, kinds), lt(fennecStageNames.seenAt, now), isNull(fennecStageNames.goneAt)));
  }
}

export interface DealBefore {
  stageId: string | null;
  stageEnteredAt: Date | null;
  fennecUpdatedAt: Date;
}

export async function recordStageEntries(tx: DbOrTx, deals: readonly GrowthDeal[], before: ReadonlyMap<string, DealBefore>, now: Date): Promise<number> {
  const rows: Array<typeof fennecDealStageEntries.$inferInsert> = [];
  for (const d of deals) {
    if (!d.stageId || !d.stageEnteredAt) continue;
    const was = before.get(d.id);
    if (was && new Date(d.updatedAt).getTime() < was.fennecUpdatedAt.getTime()) continue;
    const entered = new Date(d.stageEnteredAt);
    if (was && was.stageId === d.stageId && was.stageEnteredAt?.getTime() === entered.getTime()) continue;
    rows.push({ id: newId("dse"), dealId: d.id, pipelineId: d.pipelineId ?? null, stageId: d.stageId, enteredAt: entered, seenAt: now });
  }
  if (!rows.length) return 0;
  const made = await tx.insert(fennecDealStageEntries).values(rows).onConflictDoNothing().returning({ id: fennecDealStageEntries.id });
  return made.length;
}

export interface StageName {
  kind: "pipeline" | "deal_stage" | "lead_stage";
  id: string;
  pipelineId: string | null;
  name: string;
  position: number;
  won: boolean;
  lost: boolean;
  archived: boolean;
  gone: boolean;
}

export async function stageNameRows(dbx: DbOrTx): Promise<StageName[]> {
  return dbx
    .select({
      kind: fennecStageNames.kind,
      id: fennecStageNames.id,
      pipelineId: fennecStageNames.pipelineId,
      name: fennecStageNames.name,
      position: fennecStageNames.position,
      won: fennecStageNames.won,
      lost: fennecStageNames.lost,
      archived: fennecStageNames.archived,
      gone: sql<boolean>`${fennecStageNames.goneAt} IS NOT NULL`,
    })
    .from(fennecStageNames)
    .orderBy(asc(fennecStageNames.kind), asc(fennecStageNames.position), asc(fennecStageNames.id));
}

export function stageWords(stage: Pick<StageName, "name" | "archived">, pipeline: string | null): string {
  return `${stage.name}${pipeline ? ` (${pipeline} pipeline)` : ""}${stage.archived ? " (archived in Fennec)" : ""}`;
}

export function stageLookup(rows: readonly StageName[]): Map<string, string> {
  const pipelines = new Map(rows.filter((r) => r.kind === "pipeline").map((r) => [r.id, r.name]));
  const out = new Map<string, string>();
  for (const r of rows) {
    if (r.kind === "deal_stage") out.set(r.id, stageWords(r, r.pipelineId ? (pipelines.get(r.pipelineId) ?? null) : null));
    else if (r.kind === "lead_stage") out.set(`lead:${r.id}`, r.name + (r.archived ? " (archived in Fennec)" : ""));
  }
  return out;
}

export interface StageChoices {
  stages: Array<{ id: string; label: string; pipeline: string }>;
  leadStages: Array<{ key: string; name: string }>;
}

export async function stageChoices(dbx: DbOrTx): Promise<StageChoices> {
  const rows = await stageNameRows(dbx);
  const pipelines = new Map(rows.filter((r) => r.kind === "pipeline").map((r) => [r.id, r]));
  return {
    stages: rows
      .filter((r) => r.kind === "deal_stage" && !r.archived && !r.gone)
      .map((r) => ({ id: r.id, label: r.name, pipeline: (r.pipelineId && pipelines.get(r.pipelineId)?.name) || "Fennec" }))
      .sort((a, b) => a.pipeline.localeCompare(b.pipeline)),
    leadStages: rows.filter((r) => r.kind === "lead_stage" && !r.archived && !r.gone).map((r) => ({ key: r.id, name: r.name })),
  };
}

export const DEALS_REFUSE = `Deal stages come from Fennec's deals, which only people who can manage ${HEAD.name} see here.`;
export { DEALS_KEPT_JOURNEY } from "./words";
export const DEALS_KEPT = `These rules hold a condition on Fennec's deals, so they stay exactly as they were set: only people who can manage ${HEAD.name} change them. The name and description are yours to change.`;

/**
 * Each as stable text with its place, so the same condition moved to another place reads as new, and a trigger's
 * stages count like conditions.
 */
export function dealConditions(value: unknown, out: Set<string> = new Set(), place = ""): Set<string> {
  if (Array.isArray(value)) for (const v of value) dealConditions(v, out, place);
  else if (value && typeof value === "object") {
    const o = value as Record<string, unknown>;
    const here = typeof o.id === "string" && o.id.startsWith("stp_") ? o.id : place;
    if (typeof o.field === "string" && dealFields().has(o.field)) out.add(JSON.stringify([here, o.field, o.key ?? null, o.op, o.value ?? null]));
    else if (o.kind === "deal_stage" && Array.isArray(o.stage_ids)) for (const id of o.stage_ids) out.add(JSON.stringify([here, "deal_stage", String(id)]));
    else for (const [k, v] of Object.entries(o)) dealConditions(v, out, here || k);
  }
  return out;
}
/** Every field whose registry entry carries the `deals` flag, so a new one is gated wherever deals are. */
let deals: Set<string> | null = null;
const dealFields = (): Set<string> => (deals ??= new Set(Object.entries(FIELDS).filter(([, f]) => (f as FieldDef).deals === true).map(([k]) => k)));
