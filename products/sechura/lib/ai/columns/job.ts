import { sql, type SQL } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { emitDerived } from "@/lib/automations/engine/hook";
import { aiProvenance, recordIssues, SETTLED_CHANNEL, systemOf } from "@/lib/core/computed/compute";
import { loadGraph } from "@/lib/core/computed/graph";
import { invalidateComputed, wakeWaiting } from "@/lib/core/computed/invalidate";
import { newAcc, saveSet } from "@/lib/core/computed/sources";
import { ident, srcColumnOf } from "@/lib/core/ddl/manager";
import { loadTypeDefs, loadTypeDefsForWrite } from "@/lib/core/defs";
import { appendRecordEvent } from "@/lib/core/records/events";
import { columnAssignments, loadRecords, type LoadedRecord } from "@/lib/core/records/rows";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, pgCode, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { enqueueJob } from "@/lib/jobs/service";
import { emitProjection } from "@/lib/portal/projection";
import { callModel } from "../call";
import type { AiRefusalCode } from "../contract";
import { takeQuota } from "../quota";
import { loadAiSettings } from "../settings";
import { loadAiValue, refusedMeta, saveAiEventMeta, saveAiValue, type AiValueMeta } from "./compute";
import { aiPromptVersion, aiTierOf, computedInputs, isAiColumn } from "./define";
import { aiRequestParts, inputHash, storedFromAnswer, type AiRequestParts } from "./prompt";

/**
 * Settles one AI value the compute pass handed over (`computed_dirty.ai_since = since`).
 * - The quota is taken as the workspace's System principal. Over the cap, or AI off: an error value with
 * the reason, never queued silently.
 * - No transaction is held across the model call.
 * - Publish in the usual lock order (type gate, row lock), only if the input hash under the lock is still
 * the one called with and no computed input is dirty; the dirty row goes only if `latest` is unchanged.
 * A database error or a transport fault throws, so the job retries. A provider's answer is never retried
 * here: a failure settles as an error value.
 */

export interface AiColumnJob { workspaceId: Id; recordId: Id; fieldId: Id; since?: string }

type Outcome =
  | { kind: "value"; value: unknown; meta: AiValueMeta; message: null }
  | { kind: "error"; meta: AiValueMeta; message: string };

const CALL_TIMEOUT_MS = 60_000;
const INVALID_OUTPUT = "The model's answer didn't fit this column.";

interface Prepared {
  defs: ObjectTypeDef; field: FieldDef; rec: LoadedRecord; parts: AiRequestParts; hash: Buffer; system: Actor;
}

async function handBack(tx: Tx, j: AiColumnJob): Promise<void> {
  await tx.execute(sql`UPDATE computed_dirty SET ai_since = NULL, dirtied_at = clock_timestamp() WHERE record_id = ${j.recordId} AND field_id = ${j.fieldId}`);
  await enqueueJob(tx, "compute.recalc", { workspaceId: j.workspaceId, recordId: j.recordId }, { queue: "compute" });
}

/** Whether a computed input this column reads on the record is dirty (it must settle first). */
async function inputsDirty(tx: Tx, defs: ObjectTypeDef, field: FieldDef, recordId: Id): Promise<boolean> {
  const ids = computedInputs(defs, field).map((f) => f.id);
  if (!ids.length) return false;
  return !!(await one(tx, sql`SELECT 1 FROM computed_dirty WHERE record_id = ${recordId}
    AND field_id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]) LIMIT 1`));
}

const sinceMatches = (a: unknown, since: string | undefined) => since === undefined || (typeof a === "string" && a === since);

async function prepare(j: AiColumnJob): Promise<Prepared | "gone" | "hand_back"> {
  return withReadSnapshot(async (tx) => {
    const d = await one<{ since: string | null; type_id: Id }>(tx, sql`
      SELECT to_char(d.ai_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS since, ri.object_type_id AS type_id
      FROM computed_dirty d JOIN record_index ri ON ri.id = d.record_id
      WHERE d.record_id = ${j.recordId} AND d.field_id = ${j.fieldId}`);
    // Settled already, or handed again since (a newer job owns it): stand down.
    if (!d || d.since === null || !sinceMatches(d.since, j.since)) return "gone" as const;
    const defs = await loadTypeDefs(tx, d.type_id);
    const field = defs.fields.find((f) => f.id === j.fieldId && !f.archivedAt && f.columnName);
    if (!field || !isAiColumn(field)) return "hand_back" as const; // the compute pass clears a row for a column that's gone
    if (await inputsDirty(tx, defs, field, j.recordId)) return "hand_back" as const;
    const [rec] = await loadRecords(tx, defs, [j.recordId]);
    if (!rec) return "hand_back" as const;
    const settings = await loadAiSettings(tx, j.workspaceId);
    const parts = await aiRequestParts(tx, defs, field, { title: rec.row.title, boardId: rec.row.boardId, stored: rec.stored });
    const hash = inputHash(field, parts, settings.caps.promptBytes[aiTierOf(field)], aiTierOf(field));
    const system = await systemOf(tx, j.workspaceId);
    return { defs, field, rec, parts, hash, system };
  });
}

async function compute(j: AiColumnJob, p: Prepared): Promise<Outcome> {
  const { field } = p;
  const tier = aiTierOf(field);
  const prior = await withReadSnapshot((tx) => loadAiValue(tx, j.recordId, j.fieldId));
  if (prior && prior.outcome === "ok" && prior.inputHash?.equals(p.hash))
    return { kind: "value", value: p.rec.stored.get(field.id) ?? null, meta: { ...prior, outcome: "ok", inputHash: p.hash }, message: null };
  const refs = { recordId: j.recordId, fieldId: j.fieldId, boardId: p.rec.row.boardId };
  const error = (code: AiRefusalCode, message: string, more: Partial<AiValueMeta> = {}): Outcome => ({ kind: "error", meta: { ...refusedMeta(field, code), ...more }, message });

  const q = await takeQuota({ feature: "column", principal: p.system });
  if (!q.ok) return error(q.code, q.message); // refused before sending: counted, no ai_call row, so no call id
  const r = await callModel({
    feature: "column", principal: p.system, tier, system: p.parts.system, data: p.parts.data, output: p.parts.output,
    quota: q.ticket, refs, timeoutMs: CALL_TIMEOUT_MS,
  });
  if (!r.ok) return error(r.code, r.message, { callId: r.callId });
  const facts = { mode: r.mode, model: r.model, evaluated: r.evaluated, callId: r.callId };
  const stored = storedFromAnswer(field, r.value, p.parts.candidates);
  if (!stored.ok) return error("invalid_output", INVALID_OUTPUT, facts);
  return {
    kind: "value", value: stored.value, message: null,
    meta: { inputHash: p.hash, promptVersion: aiPromptVersion(field), tier, ...facts, outcome: "ok" },
  };
}

/** Under the record's lock, and only if it still answers the record's inputs. */
async function publish(j: AiColumnJob, p: Prepared, out: Outcome): Promise<void> {
  await withCommandTx(async (tx) => {
    const defs = await loadTypeDefsForWrite(tx, p.defs.id);
    const g = await loadGraph(tx, j.workspaceId);
    const [rec] = await loadRecords(tx, defs, [j.recordId], { lock: true });
    const field = defs.fields.find((f) => f.id === j.fieldId && !f.archivedAt && f.columnName);
    const d = await one<{ latest: string; since: string | null; had_error: boolean }>(tx, sql`
      SELECT d.latest::text, to_char(d.ai_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS since,
             EXISTS (SELECT 1 FROM computed_error e WHERE e.record_id = d.record_id AND e.field_id = d.field_id) AS had_error
      FROM computed_dirty d WHERE d.record_id = ${j.recordId} AND d.field_id = ${j.fieldId}`);
    if (!d || d.since === null || !sinceMatches(d.since, j.since)) return; // settled or superseded meanwhile
    if (!rec || !field || !isAiColumn(field) || (await inputsDirty(tx, defs, field, j.recordId))) return handBack(tx, j);
    const settings = await loadAiSettings(tx, j.workspaceId);
    const parts = await aiRequestParts(tx, defs, field, { title: rec.row.title, boardId: rec.row.boardId, stored: rec.stored });
    if (!inputHash(field, parts, settings.caps.promptBytes[aiTierOf(field)], aiTierOf(field)).equals(p.hash)) return handBack(tx, j);

    const ws = j.workspaceId;
    const acc = newAcc();
    await aiProvenance(tx, g, field, rec.sources, acc);
    const setId = await saveSet(tx, ws, acc);
    const before = rec.stored.get(field.id) ?? null;
    const beforeSet = rec.sources.get(field.id) ?? null;
    const after = out.kind === "value" ? out.value : null;
    const valueChanged = JSON.stringify(before) !== JSON.stringify(after);
    if (valueChanged || beforeSet !== setId) {
      const assigns: SQL[] = [...columnAssignments(field, after), sql`${ident(srcColumnOf(field.columnName!))} = ${setId}::bigint`];
      // Never `version`: a derived change neither conflicts a user's write nor signals a hidden source.
      await tx.execute(sql`UPDATE ${ident(defs.tableName)} SET ${sql.join(assigns, sql`, `)} WHERE id = ${j.recordId}`);
    }
    if (valueChanged) {
      const system = await systemOf(tx, ws);
      const eventId = await appendRecordEvent(tx, {
        workspaceId: ws, recordId: j.recordId, boardId: rec.row.boardId, kind: "updated", actor: system,
        cause: "derived", causeRef: null, recordVersion: rec.row.version,
        fields: [{ fieldId: field.id, before, after }],
      });
      await tx.execute(sql`INSERT INTO computed_event_source (event_id, field_id, before_set, after_set) VALUES (${eventId}, ${field.id}, ${beforeSet}::bigint, ${setId}::bigint)`);
      await saveAiEventMeta(tx, eventId, [{ fieldId: field.id, meta: out.meta }]);
      await emitDerived(tx, { workspaceId: ws, boardId: rec.row.boardId, recordId: j.recordId, eventId, actorKind: "automation" });
    }
    await saveAiValue(tx, ws, j.recordId, field.id, out.meta);
    // A derived change skips the write hooks, so the portal copy follows it here. After saveAiValue, because
    // whether a client may see the value is read from it. Also when only the facts changed.
    await emitProjection(tx, { kind: "records", workspaceId: ws, recordIds: [j.recordId], cause: "derived" });
    await recordIssues(tx, ws, j.recordId, out.message !== null || d.had_error ? new Map([[field.id, out.message]]) : new Map());

    const cleared = await rows(tx, sql`DELETE FROM computed_dirty WHERE record_id = ${j.recordId} AND field_id = ${j.fieldId} AND latest = ${d.latest}::bigint RETURNING 1`);
    if (!cleared.length) return handBack(tx, j); // invalidated again while we called: a fresh pass (it reuses this value if nothing changed)

    // Other records' readers are invalidated if the value changed; readers left waiting while it was queued
    // are woken.
    if (valueChanged || beforeSet !== setId) await invalidateComputed(tx, ws, [{ typeId: defs.id, recordIds: [j.recordId], inputs: [field.id] }], { graph: g });
    const mine = (g.dependents.get(`${defs.id}:${field.id}`) ?? []).filter((x) => x.how.k === "self").map((x) => x.node.fieldId);
    if (mine.length) {
      await tx.execute(sql`UPDATE computed_dirty SET waiting = false, dirtied_at = clock_timestamp()
        WHERE record_id = ${j.recordId} AND field_id = ANY(ARRAY[${sql.join(mine.map((f) => sql`${f}`), sql`, `)}]::uuid[])`);
      if (await one(tx, sql`SELECT 1 FROM computed_dirty WHERE record_id = ${j.recordId} LIMIT 1`))
        await enqueueJob(tx, "compute.recalc", { workspaceId: ws, recordId: j.recordId }, { queue: "compute" });
    }
    await wakeWaiting(tx, ws, g, defs.id, j.recordId, [field.id]);
    await tx.execute(sql`SELECT pg_notify(${SETTLED_CHANNEL}, ${j.recordId})`);
  });
}

export async function runAiColumnJob(payload: Record<string, unknown>): Promise<void> {
  const j: AiColumnJob = {
    workspaceId: String(payload.workspaceId), recordId: String(payload.recordId), fieldId: String(payload.fieldId),
    ...(typeof payload.since === "string" ? { since: payload.since } : {}),
  };
  const p = await prepare(j);
  if (p === "gone") return;
  if (p === "hand_back") return withCommandTx((tx) => handBack(tx, j));
  const out = await compute(j, p);
  try {
    await publish(j, p, out);
  } catch (e) {
    // An answer the database won't hold (SQLSTATE class 22) is the model's fault, so it settles as
    // `invalid_output` now: a retry would call again for the same answer and spend another unit.
    if (out.kind !== "value" || !pgCode(e)?.startsWith("22")) throw e;
    await publish(j, p, {
      kind: "error", message: INVALID_OUTPUT,
      meta: { ...refusedMeta(p.field, "invalid_output"), mode: out.meta.mode, model: out.meta.model, evaluated: out.meta.evaluated, callId: out.meta.callId },
    });
  }
}
