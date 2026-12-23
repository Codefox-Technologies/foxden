import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { loadGraph, type Graph } from "@/lib/core/computed/graph";
import { hiddenSets } from "@/lib/core/computed/sources";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { getRecord } from "@/lib/core/records/read";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { aiValueMayReachClient, type AiTier } from "../contract";
import { aiPromptVersion, aiTierOf, isAiColumn } from "./define";

/**
 * Only an evaluated model's words reach an outsider unreviewed. The source check runs first on every
 * surface; these add the outsider half.
 */

/**
 * Per `${recordId}:${fieldId}`, whether a client may see the value: every input exposed AND every AI value
 * behind it a good one from an evaluated model. An error value, one never computed, or a formula quoting
 * one is blank for clients.
 */
export async function aiPortalValues(tx: Tx, workspaceId: Id, entries: Array<{ recordId: Id; fieldId: Id; everyInputExposed: boolean }>): Promise<Map<string, boolean>> {
  const out = new Map<string, boolean>();
  if (!entries.length) return out;
  const origins = await aiOrigins(tx, workspaceId, entries);
  for (const e of entries) {
    const k = `${e.recordId}:${e.fieldId}`;
    const o = origins.get(k)!;
    out.set(k, o.ai ? aiValueMayReachClient({ everyInputExposed: e.everyInputExposed, evaluated: o.evaluated }) : e.everyInputExposed);
  }
  return out;
}

export function readsAiColumn(g: Graph, fieldId: Id): boolean {
  const n = g.nodes.get(fieldId);
  if (!n) return false;
  return n.type === "ai" || n.upstream.some((u) => g.nodes.get(u)?.type === "ai");
}

export interface AiOrigin {
  /** The value is an AI column's, or derives from one. */
  ai: boolean;
  /**
   * May reach an outsider unreviewed: no AI value behind it (on this record or on its sources) came from a
   * model that isn't evaluated. Always true when `ai` is false.
   */
  evaluated: boolean;
}

/**
 * The AI-column half only, keyed `${recordId}:${fieldId}`; an AI step's mark is the other. An outsider
 * surface never asks this alone but asks lib/ai/client-surfaces.ts, which joins both.
 */
export async function aiOrigins(tx: Tx, workspaceId: Id, pairs: Array<{ recordId: Id; fieldId: Id }>): Promise<Map<string, AiOrigin>> {
  const out = new Map<string, AiOrigin>();
  if (!pairs.length) return out;
  const g = await loadGraph(tx, workspaceId);
  const ai = pairs.filter((p) => readsAiColumn(g, p.fieldId));
  for (const p of pairs) if (!readsAiColumn(g, p.fieldId)) out.set(`${p.recordId}:${p.fieldId}`, { ai: false, evaluated: true });
  if (!ai.length) return out;

  const own = ai.filter((p) => g.nodes.get(p.fieldId)!.type === "ai");
  const good = await evaluatedValues(tx, own);
  for (const p of own) out.set(`${p.recordId}:${p.fieldId}`, { ai: true, evaluated: good.has(`${p.recordId}:${p.fieldId}`) });

  const derived = ai.filter((p) => g.nodes.get(p.fieldId)!.type !== "ai");
  if (!derived.length) return out;
  const sets = new Map<string, string | null>();
  const byType = new Map<Id, Array<{ recordId: Id; fieldId: Id }>>();
  for (const r of await rows<{ id: Id; t: Id }>(tx, sql`SELECT id, object_type_id AS t FROM record_index WHERE id = ANY(ARRAY[${sql.join(derived.map((p) => sql`${p.recordId}`), sql`, `)}]::uuid[])`))
    byType.set(r.t, [...(byType.get(r.t) ?? []), ...derived.filter((p) => p.recordId === r.id)]);
  for (const [t, list] of byType) {
    const defs = await loadTypeDefs(tx, t);
    for (const l of await loadRecords(tx, defs, [...new Set(list.map((p) => p.recordId))]))
      for (const p of list.filter((x) => x.recordId === l.row.id)) sets.set(`${p.recordId}:${p.fieldId}`, l.sources.get(p.fieldId) ?? null);
  }
  const setIds = [...new Set([...sets.values()].filter((x): x is string => !!x))];
  const members = setIds.length ? await rows<{ set_id: string; t: Id; r: Id }>(tx, sql`
    SELECT set_id::text AS set_id, object_type_id AS t, record_id AS r FROM computed_source_record
    WHERE set_id = ANY(ARRAY[${sql.join(setIds.map((x) => sql`${x}`), sql`, `)}]::bigint[])`) : [];
  const candidates = new Map<string, Array<{ recordId: Id; fieldId: Id }>>();
  for (const p of derived) {
    const k = `${p.recordId}:${p.fieldId}`;
    const set = sets.get(k);
    const list: Array<{ recordId: Id; fieldId: Id }> = [];
    for (const a of g.nodes.get(p.fieldId)!.upstream.map((u) => g.nodes.get(u)!).filter((n) => n.type === "ai")) {
      list.push({ recordId: p.recordId, fieldId: a.fieldId });
      for (const m of members) if (m.set_id === set && m.t === a.typeId) list.push({ recordId: m.r, fieldId: a.fieldId });
    }
    candidates.set(k, list);
  }
  const all = [...candidates.values()].flat();
  const bad = new Set((all.length ? await rows<{ record_id: Id; field_id: Id }>(tx, sql`
    SELECT v.record_id, v.field_id FROM ai_value v
    JOIN unnest(ARRAY[${sql.join(all.map((c) => sql`${c.recordId}`), sql`, `)}]::uuid[],
                ARRAY[${sql.join(all.map((c) => sql`${c.fieldId}`), sql`, `)}]::uuid[]) AS x(r, f) ON x.r = v.record_id AND x.f = v.field_id
    WHERE v.outcome = 'ok' AND NOT v.evaluated`) : []).map((r) => `${r.record_id}:${r.field_id}`));
  for (const [k, list] of candidates) out.set(k, { ai: true, evaluated: !list.some((c) => bad.has(`${c.recordId}:${c.fieldId}`)) });
  return out;
}

/**
 * AI text these values carry because of AI columns, keyed `${recordId}:${fieldKey}`, for a send or a copy
 * that quotes them. `evaluated` is false only when a good value from an unevaluated model is behind it.
 * `model` is null for a value derived from several.
 */
export async function aiColumnTexts(tx: Tx, workspaceId: Id, wanted: ReadonlyMap<Id, ReadonlySet<string>>): Promise<Map<string, { evaluated: boolean; model: string | null }>> {
  const out = new Map<string, { evaluated: boolean; model: string | null }>();
  if (!wanted.size) return out;
  const g = await loadGraph(tx, workspaceId);
  if (![...g.nodes.values()].some((n) => n.type === "ai")) return out; // no AI column in the workspace: one cached read
  const pairs: Array<{ recordId: Id; fieldId: Id; key: string; own: boolean }> = [];
  for (const [recordId, keys] of wanted) {
    const typeId = await typeOfRecord(tx, workspaceId, recordId);
    if (!typeId) continue;
    const defs = await loadTypeDefs(tx, typeId);
    for (const key of keys) {
      const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
      if (f && readsAiColumn(g, f.id)) pairs.push({ recordId, fieldId: f.id, key, own: g.nodes.get(f.id)!.type === "ai" });
    }
  }
  const own = pairs.filter((p) => p.own);
  if (own.length) {
    const facts = new Map((await rows<{ record_id: Id; field_id: Id; evaluated: boolean; model: string | null }>(tx, sql`
      SELECT v.record_id, v.field_id, v.evaluated, v.model FROM ai_value v
      JOIN unnest(ARRAY[${sql.join(own.map((p) => sql`${p.recordId}`), sql`, `)}]::uuid[],
                  ARRAY[${sql.join(own.map((p) => sql`${p.fieldId}`), sql`, `)}]::uuid[]) AS x(r, f) ON x.r = v.record_id AND x.f = v.field_id
      WHERE v.outcome = 'ok'`)).map((r) => [`${r.record_id}:${r.field_id}`, r]));
    for (const p of own) {
      const f = facts.get(`${p.recordId}:${p.fieldId}`);
      out.set(`${p.recordId}:${p.key}`, f ? { evaluated: f.evaluated, model: f.model } : { evaluated: true, model: null });
    }
  }
  const derived = pairs.filter((p) => !p.own);
  if (derived.length) {
    const origins = await aiOrigins(tx, workspaceId, derived);
    for (const p of derived) out.set(`${p.recordId}:${p.key}`, { evaluated: origins.get(`${p.recordId}:${p.fieldId}`)?.evaluated ?? false, model: null });
  }
  return out;
}

/** Of these pairs, those whose current AI value is a good one from an evaluated model. */
export async function evaluatedValues(tx: Tx, pairs: Array<{ recordId: Id; fieldId: Id }>): Promise<Set<string>> {
  if (!pairs.length) return new Set();
  const found = await rows<{ record_id: Id; field_id: Id }>(tx, sql`
    SELECT v.record_id, v.field_id FROM ai_value v
    JOIN unnest(ARRAY[${sql.join(pairs.map((p) => sql`${p.recordId}`), sql`, `)}]::uuid[],
                ARRAY[${sql.join(pairs.map((p) => sql`${p.fieldId}`), sql`, `)}]::uuid[]) AS x(r, f) ON x.r = v.record_id AND x.f = v.field_id
    WHERE v.outcome = 'ok' AND v.evaluated`);
  return new Set(found.map((r) => `${r.record_id}:${r.field_id}`));
}

export interface AiValueDetails {
  field: string;
  /** What the value is: computed, still computing, an error with its reason, or not computed yet. */
  state: "ok" | "pending" | "error" | "missing";
  message: string | null;
  model: string | null;
  tier: AiTier;
  /** May reach an outsider unreviewed. */
  evaluated: boolean;
  /** A good value made with an older set-up (instruction, labels, inputs or tier) than the column's now. */
  stale: boolean;
  promptVersion: string | null;
  computedAt: string | null;
}

export async function aiValueDetails(tx: Tx, actor: Actor, recordId: Id): Promise<AiValueDetails[]> {
  const scope = await loadAccessScope(tx, actor);
  const view = await getRecord(tx, actor, recordId, scope); // not_found unless the reader can read the record
  const defs = await loadTypeDefs(tx, view.record.objectTypeId);
  const fields = defs.fields.filter((f) => isAiColumn(f) && !f.archivedAt && f.columnName);
  if (!fields.length) return [];
  const [loaded] = await loadRecords(tx, defs, [recordId]);
  const sets = fields.map((f) => loaded?.sources.get(f.id)).filter((x): x is string => !!x);
  const hidden = await hiddenSets(tx, scope, sets);
  const facts = new Map((await rows<{ field_id: Id; outcome: string; model: string | null; evaluated: boolean; prompt_version: string; tier: AiTier; computed_at: Date | string }>(tx, sql`
    SELECT field_id, outcome, model, evaluated, prompt_version, tier, computed_at FROM ai_value
    WHERE record_id = ${recordId} AND field_id = ANY(ARRAY[${sql.join(fields.map((f) => sql`${f.id}`), sql`, `)}]::uuid[])`)).map((r) => [r.field_id, r]));
  const out: AiValueDetails[] = [];
  for (const f of fields) {
    const state = view.record.ai?.[f.key];
    const fact = facts.get(f.id);
    // Hidden for this reader: a value withheld shows no details at all.
    const set = loaded?.sources.get(f.id);
    if (set && hidden.has(set)) continue;
    out.push({
      field: f.key,
      state: (state?.state === "stale" ? undefined : state?.state) ?? (fact ? (fact.outcome === "ok" ? "ok" : "error") : "missing"),
      message: state?.state === "error" ? state.message : null,
      model: fact?.model ?? null, tier: aiTierOf(f), evaluated: fact?.evaluated ?? false,
      stale: fact?.outcome === "ok" && (fact.prompt_version !== aiPromptVersion(f) || fact.tier !== aiTierOf(f)),
      promptVersion: fact?.prompt_version ?? null,
      computedAt: fact ? new Date(fact.computed_at).toISOString() : null,
    });
  }
  return out;
}
