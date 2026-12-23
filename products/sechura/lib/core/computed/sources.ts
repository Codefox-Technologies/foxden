import { createHash } from "node:crypto";
import { sql, type SQL } from "drizzle-orm";
import { computedReadScope, type AccessScope } from "@/lib/access/boards";
import { MASKED } from "@/lib/access/decision";
import { recordReadPredicate } from "@/lib/access/predicate";
import { one, rows, type Tx } from "@/lib/db/tx";
import { ident, srcColumnOf } from "../ddl/manager";
import { loadTypeDefs } from "../defs";
import { isComputed } from "../fields/registry";
import type { LoadedRecord } from "../records/rows";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import type { Graph } from "./graph";
import { aiPromptVersion, aiTierOf, isAiColumn } from "@/lib/ai/columns/define";

/**
 * Every published value version names its SOURCE SET: the records and fields it was derived from,
 * transitively. The record holding the value is never listed.
 * A value is shown to P only if P can read EVERY record in its set, by each record's own live access,
 * never by the destination's board or the view's filters. A source row that no longer exists hides the
 * value too.
 * "Hidden" is itself a signal: a count, a sum or a checkbox formula is never naturally null, so a null
 * there means "a source you can't read exists". No surface may claim that hidden reads exactly like
 * missing.
 */

export interface SourceAcc { records: Map<Id, Set<Id>>; fields: Set<Id> }
export const newAcc = (): SourceAcc => ({ records: new Map(), fields: new Set() });

export function addRecords(acc: SourceAcc, typeId: Id, ids: Iterable<Id>): void {
  let s = acc.records.get(typeId);
  if (!s) acc.records.set(typeId, (s = new Set()));
  for (const id of ids) s.add(id);
}

export async function addSets(tx: Tx, acc: SourceAcc, setIds: Iterable<string | null | undefined>): Promise<void> {
  const ids = [...new Set([...setIds].filter((x): x is string => !!x))];
  if (!ids.length) return;
  const list = sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::bigint[]`;
  for (const r of await rows<{ t: Id | null; id: Id }>(tx, sql`
    SELECT DISTINCT object_type_id AS t, record_id AS id FROM computed_source_record WHERE set_id = ANY(${list})
    UNION ALL
    SELECT DISTINCT NULL::uuid, field_id FROM computed_source_field WHERE set_id = ANY(${list})`)) {
    if (r.t) addRecords(acc, r.t, [r.id]);
    else acc.fields.add(r.id);
  }
}

/** Or finds its twin by content. `memo` (hash to id) spares a pass saving one set twice. */
export async function saveSet(tx: Tx, workspaceId: Id, acc: SourceAcc, memo?: Map<string, string>): Promise<string> {
  const types = [...acc.records.keys()].filter((t) => acc.records.get(t)!.size).sort();
  const lines: string[] = [];
  let count = 0;
  for (const t of types) for (const id of [...acc.records.get(t)!].sort()) { lines.push(`r ${t} ${id}`); count++; }
  for (const f of [...acc.fields].sort()) lines.push(`f ${f}`);
  const hash = createHash("sha256").update(lines.join("\n")).digest();
  const hex = hash.toString("hex");
  const known = memo?.get(hex);
  if (known) return known;
  const id = await storeSet(tx, workspaceId, acc, types, hex, count);
  memo?.set(hex, id);
  return id;
}

async function storeSet(tx: Tx, workspaceId: Id, acc: SourceAcc, types: Id[], hex: string, count: number): Promise<string> {
  // Most recalculations change amounts, not which records count.
  const existing = await one<{ id: string }>(tx, sql`SELECT id::text FROM computed_source_set WHERE workspace_id = ${workspaceId} AND hash = decode(${hex}, 'hex')`);
  if (existing) return existing.id;
  const typeArr = sql`ARRAY[${sql.join(types.map((t) => sql`${t}`), sql`, `)}]::uuid[]`;
  const created = await one<{ id: string }>(tx, sql`
    INSERT INTO computed_source_set (workspace_id, hash, object_type_ids, record_count)
    VALUES (${workspaceId}, decode(${hex}, 'hex'), ${types.length ? typeArr : sql`'{}'::uuid[]`}, ${count})
    ON CONFLICT (workspace_id, hash) DO NOTHING RETURNING id::text`);
  if (!created) {
    // Committed, or committed by the writer we just waited on.
    const twin = await one<{ id: string }>(tx, sql`SELECT id::text FROM computed_source_set WHERE workspace_id = ${workspaceId} AND hash = decode(${hex}, 'hex')`);
    return twin!.id;
  }
  const id = created.id;
  const members: Array<[Id, Id]> = [];
  for (const t of types) for (const r of acc.records.get(t)!) members.push([t, r]);
  for (let i = 0; i < members.length; i += 5_000) {
    const chunk = members.slice(i, i + 5_000);
    await tx.execute(sql`
      INSERT INTO computed_source_record (set_id, object_type_id, record_id)
      SELECT ${id}::bigint, x.t, x.r FROM unnest(ARRAY[${sql.join(chunk.map((m) => sql`${m[0]}`), sql`, `)}]::uuid[],
                                                  ARRAY[${sql.join(chunk.map((m) => sql`${m[1]}`), sql`, `)}]::uuid[]) AS x(t, r)`);
  }
  const fields = [...acc.fields];
  if (fields.length)
    await tx.execute(sql`
      INSERT INTO computed_source_field (set_id, field_id)
      SELECT ${id}::bigint, f FROM unnest(ARRAY[${sql.join(fields.map((f) => sql`${f}`), sql`, `)}]::uuid[]) AS f`);
  return id;
}

/** P holds a grant on every board of the type, so every record of it is readable. */
export function readsWholeType(scope: AccessScope, typeId: Id): boolean {
  // A public reader reads its view's FILTERED records, never a whole board: always probe.
  if (scope.actor.principal.kind === "client" || scope.actor.principal.kind === "public") return false;
  // A read rule on the type narrows some board of it: probe.
  if (scope.rules.record.some((r) => r.objectTypeId === typeId && r.actions.includes("read"))) return false;
  for (const b of scope.boards.values()) if (b.objectTypeId === typeId && !scope.grants.has(b.id)) return false;
  return true;
}

/** A computed value derived from one is hidden. */
function hiddenFieldsOf(scope: AccessScope, typeIds: Iterable<Id>): Id[] {
  if (!scope.rules.hidden.size) return [];
  const types = new Set(typeIds);
  return [...scope.rules.hidden].filter(([, t]) => types.has(t)).map(([f]) => f);
}

/**
 * Which of these sets the reader may NOT see. An unknown set id, or a source type whose definitions can't
 * be loaded, hides (fail closed).
 */
export async function hiddenSets(tx: Tx, readerScope: AccessScope, setIds: Iterable<string>): Promise<Set<string>> {
  const scope = computedReadScope(readerScope); // An automation: its scope boards only.
  const ids = [...new Set(setIds)];
  const hidden = new Set<string>();
  if (!ids.length) return hidden;
  const sets = await rows<{ id: string; types: Id[] }>(tx, sql`
    SELECT id::text, object_type_ids AS types FROM computed_source_set
    WHERE id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::bigint[]) AND workspace_id = ${scope.actor.principal.workspaceId}`);
  const known = new Set(sets.map((s) => s.id));
  for (const id of ids) if (!known.has(id)) hidden.add(id);
  // A field rule hiding any contributing field hides the value (for an automation, any field hidden from its
  // scope's audience).
  if (scope.rules.hidden.size && sets.length) {
    const hiddenFields = [...scope.rules.hidden.keys()];
    for (const r of await rows<{ set_id: string }>(tx, sql`
      SELECT DISTINCT f.set_id::text AS set_id FROM computed_source_field f
      WHERE f.set_id = ANY(ARRAY[${sql.join(sets.map((s) => sql`${s.id}`), sql`, `)}]::bigint[])
        AND f.field_id = ANY(ARRAY[${sql.join(hiddenFields.map((x) => sql`${x}`), sql`, `)}]::uuid[])`)) hidden.add(r.set_id);
  }
  // A public reader also needs every contributing FIELD among the fields its view shows.
  if (scope.public && sets.length) {
    const shown = [...scope.public.sourceFieldIds];
    for (const r of await rows<{ set_id: string }>(tx, sql`
      SELECT DISTINCT f.set_id::text AS set_id FROM computed_source_field f
      WHERE f.set_id = ANY(ARRAY[${sql.join(sets.map((s) => sql`${s.id}`), sql`, `)}]::bigint[])
        AND ${shown.length ? sql`NOT (f.field_id = ANY(ARRAY[${sql.join(shown.map((x) => sql`${x}`), sql`, `)}]::uuid[]))` : sql`true`}`)) hidden.add(r.set_id);
  }
  const byType = new Map<Id, string[]>();
  for (const s of sets) for (const t of s.types) byType.set(t, [...(byType.get(t) ?? []), s.id]);
  for (const [t, withT] of byType) {
    if (readsWholeType(scope, t)) continue;
    let defs: ObjectTypeDef;
    try { defs = await loadTypeDefs(tx, t); } catch { for (const s of withT) hidden.add(s); continue; }
    for (const r of await rows<{ set_id: string }>(tx, sql`
      SELECT DISTINCT m.set_id::text AS set_id FROM computed_source_record m
      WHERE m.set_id = ANY(ARRAY[${sql.join(withT.map((i) => sql`${i}`), sql`, `)}]::bigint[]) AND m.object_type_id = ${t}
        AND NOT EXISTS (SELECT 1 FROM ${ident(defs.tableName)} cf_t WHERE cf_t.id = m.record_id AND ${recordReadPredicate(scope, defs, "cf_t")})`)) hidden.add(r.set_id);
  }
  return hidden;
}

/**
 * Every read that returns record values runs its rows through this, in place.
 * - A field hidden from the reader is REMOVED, as if the type didn't have it. The row is marked MASKED,
 * and access decisions refuse it: they need the hidden values.
 * - A computed value with a source the reader can't read is nulled.
 */
export async function maskComputed(tx: Tx, scope: AccessScope, defs: ObjectTypeDef, loaded: LoadedRecord[]): Promise<void> {
  if (!loaded.length) return;
  const gone = defs.fields.filter((f) => scope.rules.hidden.has(f.id));
  if (gone.length) {
    for (const l of loaded) {
      for (const f of gone) {
        delete l.row.values[f.key];
        l.stored.delete(f.id);
        l.sources.delete(f.id);
      }
      Object.defineProperty(l.row, MASKED, { value: true, enumerable: false });
    }
  }
  const fields = defs.fields.filter((f) => isComputed(f) && f.columnName && !f.archivedAt && !scope.rules.hidden.has(f.id));
  if (!fields.length) return;
  const ids: string[] = [];
  for (const l of loaded) for (const f of fields) { const s = l.sources.get(f.id); if (s) ids.push(s); }
  const hidden = await hiddenSets(tx, scope, ids);
  for (const l of loaded) {
    for (const f of fields) {
      const s = l.sources.get(f.id);
      if (!s || !hidden.has(s)) continue;
      l.stored.set(f.id, null);
      l.row.values[f.key] = null;
    }
  }
  const ai = fields.filter((f) => f.type === "ai");
  if (ai.length) await attachAiStates(tx, ai, loaded, hidden);
}

/**
 * Only for cells whose value the reader may see: a hidden value shows no state either, so its reason can't
 * tell anything.
 */
async function attachAiStates(tx: Tx, fields: FieldDef[], loaded: LoadedRecord[], hidden: Set<string>): Promise<void> {
  const recs = sql`ARRAY[${sql.join(loaded.map((l) => sql`${l.row.id}`), sql`, `)}]::uuid[]`;
  const fids = sql`ARRAY[${sql.join(fields.map((f) => sql`${f.id}`), sql`, `)}]::uuid[]`;
  const now = sql.join(fields.filter(isAiColumn).map((f) => sql`(${f.id}::uuid, ${aiPromptVersion(f)}, ${aiTierOf(f)})`), sql`, `);
  const states = await rows<{ record_id: Id; field_id: Id; outcome: string | null; message: string | null }>(tx, sql`
    SELECT d.record_id, d.field_id, NULL::text AS outcome, NULL::text AS message
    FROM computed_dirty d WHERE d.record_id = ANY(${recs}) AND d.field_id = ANY(${fids})
    UNION ALL
    SELECT v.record_id, v.field_id, v.outcome, e.message
    FROM ai_value v LEFT JOIN computed_error e ON e.record_id = v.record_id AND e.field_id = v.field_id
    WHERE v.record_id = ANY(${recs}) AND v.field_id = ANY(${fids}) AND v.outcome <> 'ok'
    ${fields.some(isAiColumn) ? sql`UNION ALL
    SELECT v.record_id, v.field_id, 'stale' AS outcome, NULL::text AS message
    FROM ai_value v JOIN (VALUES ${now}) AS c(f, pv, tier) ON c.f = v.field_id
    WHERE v.record_id = ANY(${recs}) AND v.outcome = 'ok' AND (v.prompt_version <> c.pv OR v.tier <> c.tier)` : sql``}`);
  if (!states.length) return;
  const byRecord = new Map(loaded.map((l) => [l.row.id, l]));
  for (const st of states) {
    const l = byRecord.get(st.record_id);
    const f = fields.find((x) => x.id === st.field_id);
    if (!l || !f) continue;
    const set = l.sources.get(f.id);
    if (set && hidden.has(set)) continue;
    l.row.ai ??= {};
    if (st.outcome === null) l.row.ai[f.key] = { state: "pending" };
    else if (st.outcome === "stale") { if (!l.row.ai[f.key]) l.row.ai[f.key] = { state: "stale" }; }
    else if (l.row.ai[f.key]?.state !== "pending")
      l.row.ai[f.key] = { state: "error", code: st.outcome, message: st.message ?? "This value couldn't be computed." };
  }
}

/**
 * The natural types once a field's values are settled, but the wider `sourceTypes` while it or anything it
 * reads is dirty: stored values may still come from a definition that read more, and the SQL form must
 * agree with the yes/no form for EVERY stored row. Runs in the reader's snapshot.
 */
export async function operandSourceTypes(tx: Tx, g: Graph, typeIds: Iterable<Id>): Promise<(fieldId: Id) => Id[] | undefined> {
  const nodes = [...new Set(typeIds)].flatMap((t) => g.byType.get(t) ?? []);
  const widened = nodes.filter((n) => n.sourceTypes.length !== n.naturalTypes.length);
  const stale = new Set<Id>();
  if (widened.length) {
    const ids = [...new Set(widened.flatMap((n) => [n.fieldId, ...n.upstream]))];
    for (const r of await rows<{ f: Id }>(tx, sql`
      SELECT f FROM unnest(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]) AS f
      WHERE EXISTS (SELECT 1 FROM computed_dirty d WHERE d.field_id = f)`)) stale.add(r.f);
  }
  return (fieldId) => {
    const n = g.nodes.get(fieldId);
    if (!n) return undefined;
    if (n.sourceTypes.length === n.naturalTypes.length) return n.sourceTypes;
    return stale.has(n.fieldId) || n.upstream.some((u) => stale.has(u)) ? n.sourceTypes : n.naturalTypes;
  };
}

let aliasN = 0;
const alias = (p: string) => `${p}${++aliasN % 1_000_000}`;

/**
 * The SQL form of the same check, for filter, sort and group operands. A set holding a type outside
 * `sourceTypes` fails closed. When the reader reads every source type whole, the plain column is returned
 * (index-backed).
 */
export function visibleValueSql(
  readerScope: AccessScope, lookup: (id: Id) => ObjectTypeDef | undefined, f: FieldDef, sourceTypes: Id[], tableAlias: string, value: SQL,
): SQL {
  const scope = computedReadScope(readerScope); // An automation: its scope boards only.
  const hiddenFields = hiddenFieldsOf(scope, [f.objectTypeId, ...sourceTypes]);
  if (!hiddenFields.length && sourceTypes.every((t) => readsWholeType(scope, t))) return value;
  const a = sql.identifier(tableAlias);
  const s = sql`${a}.${ident(srcColumnOf(f.columnName!))}`;
  const cs = sql.identifier(alias("cf_cs"));
  const probes: SQL[] = [];
  for (const t of sourceTypes) {
    if (readsWholeType(scope, t)) continue;
    const defs = lookup(t);
    if (!defs) return sql`NULL`;
    const m = sql.identifier(alias("cf_m"));
    const tn = alias("cf_t");
    probes.push(sql`NOT EXISTS (SELECT 1 FROM computed_source_record ${m} WHERE ${m}.set_id = ${cs}.id AND ${m}.object_type_id = ${t}::uuid
      AND NOT EXISTS (SELECT 1 FROM ${ident(defs.tableName)} ${sql.identifier(tn)} WHERE ${sql.identifier(tn)}.id = ${m}.record_id AND ${recordReadPredicate(scope, defs, tn)}))`);
  }
  if (hiddenFields.length) {
    const fx = sql.identifier(alias("cf_f"));
    probes.push(sql`NOT EXISTS (SELECT 1 FROM computed_source_field ${fx} WHERE ${fx}.set_id = ${cs}.id
      AND ${fx}.field_id = ANY(ARRAY[${sql.join(hiddenFields.map((x) => sql`${x}`), sql`, `)}]::uuid[]))`);
  }
  const types = sql`ARRAY[${sql.join(sourceTypes.map((t) => sql`${t}`), sql`, `)}]::uuid[]`;
  const ok = sql`EXISTS (SELECT 1 FROM computed_source_set ${cs} WHERE ${cs}.id = ${s} AND ${cs}.object_type_ids <@ ${types}${probes.length ? sql` AND ${sql.join(probes, sql` AND `)}` : sql``})`;
  return sql`(CASE WHEN ${s} IS NULL OR ${ok} THEN ${value} END)`;
}
