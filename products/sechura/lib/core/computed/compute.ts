import { sql, type SQL } from "drizzle-orm";
import { logError } from "@/lib/ops/log";
import { loadSystemPrincipal, systemActor, type Actor } from "@/lib/access/actor";
import { getDb } from "@/lib/db/client";
import { one, pgCode, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { enqueueJob } from "@/lib/jobs/service";
import { ident, srcColumnOf } from "../ddl/manager";
import { loadTypeDefs, loadTypeDefsForWrite } from "../defs";
import { appendRecordEvent } from "../records/events";
import { emitDerived } from "@/lib/automations/engine/hook";
import { columnAssignments, loadRecords, type LoadedRecord } from "../records/rows";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import { evaluate, tidy, type EvalIssue, type FValue } from "./formula";
import { aiInputsOf, loadGraph, refsOf, type CNode, type Graph } from "./graph";
import { AI_HANDOFF_STALE, aiInPass, handOff, saveAiEventMeta, saveAiValue, type AiValueMeta } from "@/lib/ai/columns/compute";
import { aiMode } from "@/lib/ai/mode";
import { loadAiSettings } from "@/lib/ai/settings";
import type { AiSettings } from "@/lib/ai/contract";
import { invalidateComputed, wakeWaiting } from "./invalidate";
import { addRecords, addSets, newAcc, saveSet, type SourceAcc } from "./sources";
import { emitProjection } from "@/lib/portal/projection";

/**
 * One job = one record, under its row lock (type gate first): recompute the dirty fields in rank order,
 * publish by patch (never bumping `version`), and delete each dirty row only if its `latest` is unchanged,
 * so a newer invalidation is always recomputed.
 * A field whose computed input on another record is still dirty stays dirty, marked `waiting`, and the
 * input's recalculation wakes it: no dirty row means computed from settled inputs.
 * NOTIFY `sechura_computed` is only a wake-up: waiters re-check the table.
 * A value that can't be calculated publishes NULL and records why, so one bad value can't wedge the queue.
 * Database errors still throw: the job retries.
 * An AI column handed to the `ai` queue (`computed_dirty.ai_since`) stays dirty, and these loops leave it
 * alone until its job settles it.
 */

export const SETTLED_CHANNEL = "sechura_computed";
const SWEEP_BATCH = 500;

/**
 * Returns the records it woke; each already has a queued job. `afterRead` is a test seam: it runs once the
 * dirty rows have been read.
 */
export async function recalcRecord(recordId: Id, opts: { afterRead?: () => Promise<void> } = {}): Promise<Id[]> {
  // No dirty row, or only rows waiting on an input: done, without the gate or the row lock. An old wait (its
  // waker lost) is re-run.
  const [head] = (await getDb().execute(sql`
    SELECT workspace_id, object_type_id FROM record_index
    WHERE id = ${recordId} AND EXISTS (SELECT 1 FROM computed_dirty WHERE record_id = ${recordId}
      AND (NOT waiting OR dirtied_at < clock_timestamp() - interval '30 seconds') AND ${notHanded()})`)) as unknown as Array<{ workspace_id: Id; object_type_id: Id }>;
  if (!head) return [];
  return withCommandTx(async (tx): Promise<Id[]> => {
    const ws = head.workspace_id;
    const defs = await loadTypeDefsForWrite(tx, head.object_type_id);
    const g = await loadGraph(tx, ws);
    const [rec] = await loadRecords(tx, defs, [recordId], { lock: true });
    const dirty = await rows<{ field_id: Id; latest: string; had_error: boolean; handed: boolean }>(tx, sql`
      SELECT d.field_id, d.latest::text, (e.field_id IS NOT NULL) AS had_error, NOT (${notHanded("d")}) AS handed
      FROM computed_dirty d LEFT JOIN computed_error e ON e.record_id = d.record_id AND e.field_id = d.field_id
      WHERE d.record_id = ${recordId} ORDER BY d.field_id`);
    if (!dirty.length) return [];
    await opts.afterRead?.();

    const batch: Array<{ node: CNode; field: FieldDef }> = [];
    if (rec) {
      for (const d of dirty) {
        const node = g.nodes.get(d.field_id);
        const field = defs.fields.find((f) => f.id === d.field_id && f.columnName && !f.archivedAt);
        if (node && field && node.typeId === defs.id) batch.push({ node, field });
      }
      batch.sort((a, b) => a.node.rank - b.node.rank);
    }

    const values = new Map(rec?.stored);
    const sets = new Map(rec?.sources);
    // A provenance-only change (a source that contributes nothing) updates the source column alone.
    const changes: Array<{ field: FieldDef; before: unknown; after: unknown; beforeSet: string | null; afterSet: string; valueChanged: boolean }> = [];
    const issues = new Map<Id, string | null>();
    // A computed input they read is itself still dirty.
    const waiting = new Set<Id>();
    const deferred = new Set<Id>(dirty.filter((d) => d.handed && batch.some((b) => b.field.id === d.field_id)).map((d) => d.field_id));
    const toHand: Id[] = [];
    const aiMeta = new Map<Id, AiValueMeta>();
    let ai: { settings: AiSettings; mode: ReturnType<typeof aiMode> } | null = null;
    const pass: Pass = { reads: new Map(), accs: new Map() };
    const setMemo = new Map<string, string>();
    for (const { node, field } of batch) {
      if (deferred.has(field.id)) continue; // In the AI queue's hands: settled by its job.
      const reads = field.type === "formula" ? refsOf(field.options) : field.type === "ai" ? aiInputsOf(field.options) : [];
      if (reads.some((id) => waiting.has(id) || deferred.has(id))) { waiting.add(field.id); continue; }
      const acc = newAcc();
      const issue: EvalIssue = {};
      let value: unknown;
      if (field.type === "ai") {
        ai ??= { settings: await loadAiSettings(tx, ws), mode: aiMode() };
        const r = await aiInPass(tx, { defs, field, recordId, title: rec!.row.title, boardId: rec!.row.boardId, stored: values, settings: ai.settings, mode: ai.mode });
        if (r.kind === "defer") { deferred.add(field.id); toHand.push(field.id); continue; }
        await aiProvenance(tx, g, field, sets, acc, pass);
        aiMeta.set(field.id, r.meta);
        if (r.kind === "refuse") issue.message = r.message;
        value = r.kind === "reuse" ? rec!.stored.get(field.id) ?? null : null;
      } else try {
        value = await computeValue(tx, g, defs, node, field, rec!, values, sets, acc, issue, pass);
      } catch (e) {
        if (pgCode(e)) throw e; // The transaction is aborted: let the job retry.
        logError(`[compute] ${recordId} ${field.id}`, e);
        issue.message ??= "This value couldn't be calculated.";
        value = null;
      }
      if (value === WAIT) { waiting.add(field.id); continue; }
      if (issue.message) value = null;
      issues.set(field.id, issue.message ?? null);
      const setId = await saveSet(tx, ws, acc, setMemo);
      pass.accs.set(field.id, acc);
      const before = rec!.stored.get(field.id) ?? null;
      const beforeSet = rec!.sources.get(field.id) ?? null;
      values.set(field.id, value);
      sets.set(field.id, setId);
      const valueChanged = !same(before, value);
      if (valueChanged || beforeSet !== setId) changes.push({ field, before, after: value, beforeSet, afterSet: setId, valueChanged });
    }

    // Clear before publishing, so an input's worker never holds this record's dirty rows while it waits on
    // ours (a waiting reader holds a share lock on the input's row until it commits). A row goes only if its
    // `latest` is unchanged; rows for fields that are gone are simply cleared.
    const toClear = dirty.filter((d) => !waiting.has(d.field_id) && !deferred.has(d.field_id));
    if (waiting.size)
      await tx.execute(sql`UPDATE computed_dirty SET waiting = true, dirtied_at = clock_timestamp()
        WHERE record_id = ${recordId} AND field_id = ANY(ARRAY[${sql.join([...waiting].map((f) => sql`${f}`), sql`, `)}]::uuid[])`);
    const settled = toClear.length ? (await rows<{ field_id: Id }>(tx, sql`
      DELETE FROM computed_dirty d USING unnest(ARRAY[${sql.join(toClear.map((x) => sql`${x.field_id}`), sql`, `)}]::uuid[],
                                              ARRAY[${sql.join(toClear.map((x) => sql`${x.latest}`), sql`, `)}]::bigint[]) AS x(f, l)
      WHERE d.record_id = ${recordId} AND d.field_id = x.f AND d.latest = x.l
      RETURNING d.field_id`)).map((r) => r.field_id) : [];
    const moved = settled.length < toClear.length;

    if (changes.length) {
      const assigns: SQL[] = [];
      for (const c of changes) assigns.push(...columnAssignments(c.field, c.after), sql`${ident(srcColumnOf(c.field.columnName!))} = ${c.afterSet}::bigint`);
      // Never `version`: commands check `expectedVersion` against it, and a derived change must neither conflict
      // a user's write nor signal that a hidden source moved.
      await tx.execute(sql`UPDATE ${ident(defs.tableName)} SET ${sql.join(assigns, sql`, `)} WHERE id = ${recordId}`);
      const versions = changes.filter((c) => c.valueChanged);
      if (versions.length) {
        const system = await systemOf(tx, ws);
        const eventId = await appendRecordEvent(tx, {
          workspaceId: ws, recordId, boardId: rec!.row.boardId, kind: "updated", actor: system,
          cause: "derived", causeRef: null, recordVersion: rec!.row.version,
          fields: versions.map((c) => ({ fieldId: c.field.id, before: c.before, after: c.after })),
        });
        await tx.execute(sql`
          INSERT INTO computed_event_source (event_id, field_id, before_set, after_set)
          VALUES ${sql.join(versions.map((c) => sql`(${eventId}, ${c.field.id}, ${c.beforeSet}::bigint, ${c.afterSet}::bigint)`), sql`, `)}`);
        await saveAiEventMeta(tx, eventId, versions.flatMap((c) => (aiMeta.has(c.field.id) ? [{ fieldId: c.field.id, meta: aiMeta.get(c.field.id)! }] : [])));
        // Record.derived_changed / record.field_matches (opt-in triggers).
        await emitDerived(tx, { workspaceId: ws, boardId: rec!.row.boardId, recordId, eventId, actorKind: "automation" });
      }
      await invalidateComputed(tx, ws, [{ typeId: defs.id, recordIds: [recordId], inputs: changes.map((c) => c.field.id) }], {
        graph: g, exclude: new Set(batch.map((b) => `${recordId}:${b.node.fieldId}`)),
      });
      // A derived change skips the write hooks; the portal copy follows it here.
      await emitProjection(tx, { kind: "records", workspaceId: ws, recordIds: [recordId], cause: "derived" });
    }

    for (const [fieldId, meta] of aiMeta) await saveAiValue(tx, ws, recordId, fieldId, meta);
    for (const h of await handOff(tx, recordId, toHand))
      await enqueueJob(tx, "ai.column", { workspaceId: ws, recordId, fieldId: h.fieldId, since: h.since }, { queue: "ai" });

    const hadError = new Set(dirty.filter((d) => d.had_error).map((d) => d.field_id));
    await recordIssues(tx, ws, recordId, new Map([...issues].filter(([f, m]) => m !== null || hadError.has(f))));
    const woken = await wakeWaiting(tx, ws, g, defs.id, recordId, settled);

    if (moved) await enqueueJob(tx, "compute.recalc", { workspaceId: ws, recordId }, { queue: "compute" });
    else await tx.execute(sql`SELECT pg_notify(${SETTLED_CHANNEL}, ${recordId})`);
    return woken;
  });
}

/**
 * A chain across records settles in one job instead of one queue hop per link. Each woken record also has
 * its own queued job, the durable fallback.
 */
async function recalcChain(recordId: Id): Promise<void> {
  let next = await recalcRecord(recordId);
  for (let hop = 0; next.length && hop < 20; hop++) {
    const woken: Id[] = [];
    for (const r of next) {
      try {
        woken.push(...(await recalcRecord(r)));
      } catch (e) {
        logError(`[compute] ${r} (woken) failed; its queued job retries it`, e);
      }
    }
    next = [...new Set(woken)];
  }
}

/**
 * Not in the `ai` queue's hands, unless handed so long ago that its job is taken for dead.
 * `notHanded("d")` qualifies the column.
 */
const notHanded = (a?: string) => sql.raw(`(${a ? `${a}.` : ""}ai_since IS NULL OR ${a ? `${a}.` : ""}ai_since < clock_timestamp() - interval '${AI_HANDOFF_STALE}')`);

export async function recordIssues(tx: Tx, ws: Id, recordId: Id, issues: Map<Id, string | null>): Promise<void> {
  if (!issues.size) return;
  const ok = [...issues].filter(([, m]) => m === null).map(([f]) => f);
  const bad = [...issues].filter((x): x is [Id, string] => x[1] !== null);
  if (ok.length)
    await tx.execute(sql`DELETE FROM computed_error WHERE record_id = ${recordId}
      AND field_id = ANY(ARRAY[${sql.join(ok.map((f) => sql`${f}`), sql`, `)}]::uuid[])`);
  for (const [f, m] of bad)
    await tx.execute(sql`
      INSERT INTO computed_error (record_id, field_id, workspace_id, message) VALUES (${recordId}, ${f}, ${ws}, ${m})
      ON CONFLICT (record_id, field_id) DO UPDATE SET message = EXCLUDED.message, at = now()`);
}

/**
 * Oldest first; requeues itself if more remain. A record that fails is logged and skipped: it never stops
 * the sweep.
 */
export async function sweepDirty(workspaceId?: Id): Promise<void> {
  // A waiting record is woken by its input, unless the wait is old (its waker lost).
  const ids = await withCommandTx((tx) => rows<{ record_id: Id }>(tx, sql`
    SELECT record_id FROM computed_dirty ${workspaceId ? sql`WHERE workspace_id = ${workspaceId}` : sql``}
    GROUP BY record_id HAVING bool_or((NOT waiting OR dirtied_at < clock_timestamp() - interval '30 seconds') AND ${notHanded()})
    ORDER BY min(pending_since) LIMIT ${SWEEP_BATCH}`));
  let failed = 0;
  for (const r of ids) {
    try {
      await recalcRecord(r.record_id);
    } catch (e) {
      failed++;
      logError(`[compute] sweep: ${r.record_id} failed`, e);
    }
  }
  // A full batch of failures would select itself again: stop.
  if (failed === ids.length && failed > 0) return;
  if (ids.length === SWEEP_BATCH) await enqueueJob(getDb(), "compute.recalc", { workspaceId: workspaceId ?? null, sweep: true }, { queue: "compute" });
}

export async function computeJob(payload: Record<string, unknown>): Promise<void> {
  if (typeof payload.recordId === "string") return recalcChain(payload.recordId);
  return sweepDirty(typeof payload.workspaceId === "string" ? payload.workspaceId : undefined);
}

interface Pass {
  reads: Map<string, { srcDefs: ObjectTypeDef; ids: Id[]; sources: LoadedRecord[] | null }>;
  accs: Map<Id, SourceAcc>;
}

/** It never changes once the workspace exists. */
const systems = new Map<Id, Actor>();
export async function systemOf(tx: Tx, ws: Id): Promise<Actor> {
  let a = systems.get(ws);
  if (!a) {
    a = systemActor(await loadSystemPrincipal(tx, ws));
    systems.set(ws, a);
    if (systems.size > 1000) systems.delete(systems.keys().next().value!);
  }
  return a;
}

/** A computed input on another record is still dirty. */
const WAIT = Symbol("wait");

/** Share-locks the row it finds: see recalcRecord. */
async function inputDirty(tx: Tx, fieldId: Id, ids: Id[]): Promise<boolean> {
  for (let i = 0; i < ids.length; i += 10_000) {
    const hit = await one(tx, sql`
      SELECT 1 FROM computed_dirty WHERE field_id = ${fieldId}
        AND record_id = ANY(ARRAY[${sql.join(ids.slice(i, i + 10_000).map((r) => sql`${r}`), sql`, `)}]::uuid[])
      LIMIT 1 FOR SHARE`);
    if (hit) return true;
  }
  return false;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

/** Labels for choices and stages, currency in major units. */
function formulaValue(defs: ObjectTypeDef, f: FieldDef, stored: unknown): FValue {
  if (stored === null || stored === undefined) return f.type === "checkbox" ? false : null;
  // An AI column's label reads as its text, like a select's.
  if (f.options.resultType === "label") return f.options.choices?.find((c) => c.id === stored)?.label ?? null;
  if (f.options.resultType === "person") return null;
  switch (f.type) {
    case "select": return f.options.choices?.find((c) => c.id === stored)?.label ?? null;
    case "status": return defs.stages.get(f.id)?.find((s) => s.id === stored)?.label ?? null;
    case "currency": return (stored as number) / 10 ** currencyDigits(f.options.currency);
    default: return isMoney(f) ? (stored as number) / 10 ** currencyDigits(f.options.currency) : stored as FValue;
  }
}

/** A value in integer minor units of `options.currency`: a currency field, or a computed one resulting in currency. */
const isMoney = (f: FieldDef) => f.type === "currency" || f.options.resultType === "currency";

/**
 * Integer minor units, added as BigInt, in the currency the field was defined with. A source now in a
 * different currency is an error value, never a silent sum.
 */
function moneyValue(field: FieldDef, srcField: FieldDef | null, sources: LoadedRecord[], issue: EvalIssue): unknown {
  const code = field.options.currency ?? "GBP";
  if (!srcField || !isMoney(srcField) || (srcField.options.currency ?? "GBP") !== code) {
    issue.message ??= `This adds amounts in different currencies (${srcField?.options.currency ?? "none"} into ${code}).`;
    return null;
  }
  const vs = sources.map((l) => l.stored.get(srcField.id)).filter((v): v is number => typeof v === "number" && Number.isInteger(v));
  if (field.type === "lookup") return vs[0] ?? null;
  const safe = (n: bigint) => {
    if (n > BigInt(Number.MAX_SAFE_INTEGER) || n < BigInt(Number.MIN_SAFE_INTEGER)) { issue.message ??= "This amount is out of range."; return null; }
    return Number(n);
  };
  switch (field.options.agg) {
    case "sum": return safe(vs.reduce((s, v) => s + BigInt(v), 0n));
    case "avg": {
      if (!vs.length) return null;
      const t = vs.reduce((s, v) => s + BigInt(v), 0n);
      const n = BigInt(vs.length);
      const q = t / n; const r = t % n; // Half away from zero.
      return safe(2n * (r < 0n ? -r : r) >= n ? q + (t < 0n ? -1n : 1n) : q);
    }
    case "min": return vs.length ? vs.reduce((m, v) => (v < m ? v : m)) : null;
    case "max": return vs.length ? vs.reduce((m, v) => (v > m ? v : m)) : null;
  }
  return null;
}

function currencyDigits(code: string | undefined): number {
  try {
    return new Intl.NumberFormat("en", { style: "currency", currency: code ?? "GBP" }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch { return 2; }
}

/** Null when it doesn't fit; an out-of-range number is an issue. */
function coerce(field: FieldDef, v: FValue, issue?: EvalIssue): unknown {
  if (v === null || v === undefined) return null;
  switch (field.options.resultType) {
    case "number":
      if (typeof v !== "number") return null;
      if (!Number.isFinite(v)) { if (issue) issue.message ??= "This number is out of range."; return null; }
      return tidy(v);
    case "checkbox": return typeof v === "boolean" ? v : null;
    case "date": {
      if (typeof v !== "string") return null;
      const d = v.slice(0, 10);
      return /^\d{4}-\d{2}-\d{2}$/.test(d) && !Number.isNaN(Date.parse(`${d}T00:00:00Z`)) ? d : null;
    }
    case "datetime": {
      if (typeof v !== "string") return null;
      const t = Date.parse(v.length === 10 ? `${v}T00:00:00Z` : v);
      return Number.isNaN(t) ? null : new Date(t).toISOString();
    }
    default: {
      const s = typeof v === "number" ? String(tidy(v)) : String(v);
      return s === "" ? null : s.slice(0, 10_000);
    }
  }
}

/** Each computed input brings its own sources, transitively. The record itself is never listed. */
export async function aiProvenance(tx: Tx, g: Graph, field: FieldDef, sets: Map<Id, string | null>, acc: SourceAcc, pass?: Pass): Promise<void> {
  const refs = aiInputsOf(field.options).filter((id) => id !== "title" && id !== "$board");
  for (const id of refs) acc.fields.add(id);
  const upstream = refs.filter((id) => g.nodes.has(id));
  for (const id of upstream) {
    const a = pass?.accs.get(id);
    if (!a) continue;
    for (const [t, ids] of a.records) addRecords(acc, t, ids);
    for (const f of a.fields) acc.fields.add(f);
  }
  await addSets(tx, acc, upstream.filter((id) => !pass?.accs.has(id)).map((id) => sets.get(id)));
}

async function computeValue(
  tx: Tx, g: Graph, defs: ObjectTypeDef, node: CNode, field: FieldDef, rec: LoadedRecord,
  values: Map<Id, unknown>, sets: Map<Id, string | null>, acc: SourceAcc, issue: EvalIssue, pass: Pass,
): Promise<unknown | typeof WAIT> {
  const o = field.options;
  if (field.type === "formula") {
    const v = evaluate(o.expr!, (id) => {
      if (id === "title") return rec.row.title;
      if (id === "number") return rec.row.number;
      const f = defs.fields.find((x) => x.id === id);
      return f ? formulaValue(defs, f, values.get(id)) : null;
    }, issue);
    // Every reference counts, taken branch or not: provenance errs towards hiding.
    const refs = refsOf(o).filter((id) => id !== "title" && id !== "number");
    for (const id of refs) acc.fields.add(id);
    const upstream = refs.filter((id) => g.nodes.has(id));
    for (const id of upstream) {
      const a = pass.accs.get(id);
      if (!a) continue;
      for (const [t, ids] of a.records) addRecords(acc, t, ids);
      for (const f of a.fields) acc.fields.add(f);
    }
    await addSets(tx, acc, upstream.filter((id) => !pass.accs.has(id)).map((id) => sets.get(id)));
    return coerce(field, v, issue);
  }

  if (o.via === "self") {
    // Time entries are readable exactly when their record is.
    const r = await one<{ s: string | null }>(tx, sql`
      SELECT sum(duration_s)::text AS s FROM time_entry WHERE record_id = ${rec.row.id} AND deleted_at IS NULL AND duration_s IS NOT NULL`);
    return coerce(field, Math.round((Number(r?.s ?? 0) / 3600) * 100) / 100);
  }

  // In link order, non-archived.
  if (o.via !== "children") acc.fields.add(o.via!);
  // Several lookups and rollups over one link read the same records: load them once per pass.
  const key = o.via === "children" ? `children:${node.srcType}` : `${node.edge!.field}:${node.edge!.side}:${node.srcType}`;
  let read = pass.reads.get(key);
  if (!read) {
    const srcDefs = await loadTypeDefs(tx, node.srcType!);
    let ids: Id[];
    if (o.via === "children") {
      ids = (await rows<{ id: Id }>(tx, sql`
        SELECT id FROM record_index WHERE parent_id = ${rec.row.id} AND object_type_id = ${srcDefs.id} ORDER BY id`)).map((r) => r.id);
    } else {
      const e = node.edge!;
      ids = (await rows<{ id: Id }>(tx, e.side === "from"
        ? sql`SELECT to_record AS id FROM record_link WHERE field_id = ${e.field} AND from_record = ${rec.row.id} ORDER BY position, to_record`
        : sql`SELECT from_record AS id FROM record_link WHERE field_id = ${e.field} AND to_record = ${rec.row.id} ORDER BY created_at, id`)).map((r) => r.id);
    }
    read = { srcDefs, ids, sources: null };
    pass.reads.set(key, read);
  }
  const { srcDefs, ids } = read;
  // Never compute from an input that is itself still dirty.
  if (o.sourceField && g.nodes.has(o.sourceField) && ids.length && (await inputDirty(tx, o.sourceField, ids))) return WAIT;
  if (!read.sources) {
    const loaded = new Map<Id, LoadedRecord>();
    for (let i = 0; i < ids.length; i += 10_000) for (const l of await loadRecords(tx, srcDefs, ids.slice(i, i + 10_000))) loaded.set(l.row.id, l);
    read.sources = ids.map((id) => loaded.get(id)).filter((l): l is LoadedRecord => !!l && !l.row.archivedAt && (!node.edge?.boards || node.edge.boards.includes(l.row.boardId)));
  }
  const sources = read.sources;
  addRecords(acc, srcDefs.id, sources.map((l) => l.row.id));

  const sf = o.sourceField ?? null;
  const srcField = sf && sf !== "title" && sf !== "$time" ? srcDefs.fields.find((f) => f.id === sf) ?? null : null;
  if (srcField) {
    acc.fields.add(srcField.id);
    if (g.nodes.has(srcField.id)) await addSets(tx, acc, sources.map((l) => l.sources.get(srcField.id)));
  }
  let time: Map<Id, number> | null = null;
  if (sf === "$time" && sources.length) {
    time = new Map();
    for (let i = 0; i < sources.length; i += 10_000)
      for (const r of await rows<{ record_id: Id; s: string }>(tx, sql`
        SELECT record_id, sum(duration_s)::text AS s FROM time_entry
        WHERE record_id = ANY(ARRAY[${sql.join(sources.slice(i, i + 10_000).map((l) => sql`${l.row.id}`), sql`, `)}]::uuid[]) AND deleted_at IS NULL AND duration_s IS NOT NULL
        GROUP BY record_id`)) time.set(r.record_id, Number(r.s) / 3600);
  }
  if (o.resultType === "currency") return moneyValue(field, srcField, sources, issue);
  const valueOf = (l: LoadedRecord): FValue =>
    sf === "title" ? l.row.title : sf === "$time" ? time?.get(l.row.id) ?? 0 : srcField ? formulaValue(srcDefs, srcField, l.stored.get(srcField.id)) : null;

  if (field.type === "lookup") {
    const vs = sources.map(valueOf).filter((v) => v !== null && v !== "");
    if (o.resultType !== "text" || isSingleLink(defs, o.via)) return coerce(field, vs[0] ?? null);
    return coerce(field, vs.length ? vs.map((v) => (typeof v === "number" ? String(tidy(v)) : String(v))).join(", ") : null);
  }

  if (o.agg === "count") return sf ? sources.map(valueOf).filter((v) => v !== null && v !== "" && v !== false).length : sources.length;
  if (o.agg === "progress") {
    // The share in a done stage, of the sources not cancelled (none: no value).
    const stages = new Map((srcField ? srcDefs.stages.get(srcField.id) ?? [] : []).map((st) => [st.id, st.category]));
    const counted = sources.filter((l) => stages.get(l.stored.get(srcField?.id ?? "") as Id) !== "cancelled");
    if (!counted.length) return null;
    const done = counted.filter((l) => stages.get(l.stored.get(srcField!.id) as Id) === "done").length;
    return coerce(field, Math.round((done / counted.length) * 100));
  }
  const vs = sources.map(valueOf).filter((v): v is number | string => v !== null && v !== "" && typeof v !== "boolean");
  switch (o.agg) {
    case "sum": return coerce(field, vs.reduce((s: number, v) => s + Number(v), 0), issue);
    case "avg": return vs.length ? coerce(field, vs.reduce((s: number, v) => s + Number(v), 0) / vs.length, issue) : null;
    case "min": case "max": {
      if (!vs.length) return null;
      const sorted = [...vs].sort((a, b) => (typeof a === "number" && typeof b === "number" ? a - b : String(a) < String(b) ? -1 : String(a) > String(b) ? 1 : 0));
      return coerce(field, o.agg === "min" ? sorted[0]! : sorted[sorted.length - 1]!);
    }
  }
  return null;
}

function isSingleLink(defs: ObjectTypeDef, via: unknown): boolean {
  const v = defs.fields.find((f) => f.id === via);
  return !!v && !v.options.inverseOf && v.options.many === false;
}
