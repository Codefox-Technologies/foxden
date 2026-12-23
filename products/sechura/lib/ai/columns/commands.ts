import { sql } from "drizzle-orm";
import { isSystem, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { capabilitiesOf, requireUiApproval, requireUiRecentAuth } from "@/lib/access/capabilities";
import { assertCanWrite } from "@/lib/access/decision";
import { keepPriorSourceTypes } from "@/lib/core/computed/define";
import { loadGraph } from "@/lib/core/computed/graph";
import { markDirty } from "@/lib/core/computed/invalidate";
import { hiddenSets } from "@/lib/core/computed/sources";
import { bumpSchemaGeneration, takeTypeGateExclusive } from "@/lib/core/ddl/manager";
import { invalidateTypeDefs, loadTypeDefs } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { lockForWrite } from "@/lib/core/records/commands";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import type { AiTier } from "../contract";
import { aiMode } from "../mode";
import { quotaUsed, takeManualRecompute } from "../quota";
import { admissionRefusal, loadAiSettings } from "../settings";
import { aiSecurityEvent } from "../security-hook";
import { aiPromptVersion, aiTierOf, isAiColumn, resolveAiColumnOptions } from "./define";

/**
 * What a person does to an AI column beyond adding it. Adding a column never computes the records that
 * already exist: the app shows the count and asks. After an edit, values stay until recomputed.
 * `recomputeAiColumn` is for an admin, or the owner of a type's private boards; `recomputeAiValue` for
 * anyone who may edit the record and can see the value. In the app only.
 */

const invalid = (m: string, d?: Record<string, unknown>) => new DomainError("validation", m, d);

async function lockWorkspace(tx: Tx, workspaceId: Id): Promise<void> {
  await tx.execute(sql`SELECT id FROM workspace WHERE id = ${workspaceId} FOR NO KEY UPDATE`);
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${workspaceId}`);
}

export interface AiColumnSet { instruction?: string; inputs?: string[]; tier?: AiTier; choices?: unknown[] }

/** The applier behind `update_field` on an AI column (lib/changesets/execute.ts runs it as the System actor). */
export async function setAiColumnDefinition(tx: Tx, actor: Actor, input: { fieldId: Id; set: AiColumnSet }): Promise<void> {
  if (!isSystem(actor)) requireUiApproval(actor);
  const row = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM field WHERE id = ${input.fieldId} AND workspace_id = ${actor.principal.workspaceId} AND dropped_at IS NULL`);
  if (!row) throw notFound("field");
  await lockWorkspace(tx, actor.principal.workspaceId);
  await takeTypeGateExclusive(tx, row.object_type_id);
  const defs = await loadTypeDefs(tx, row.object_type_id);
  const f = defs.fields.find((x) => x.id === input.fieldId)!;
  if (!isAiColumn(f)) throw invalid(`${f.name} isn't an AI column.`);
  const ai = f.options.ai!;
  const next = resolveAiColumnOptions(defs, {
    ai: { task: ai.task, extract: ai.extract, inputs: input.set.inputs ?? ai.inputs, instruction: input.set.instruction ?? ai.instruction, tier: input.set.tier ?? ai.tier },
    choices: input.set.choices ?? f.options.choices,
  }, newId, f.id);
  const before = await loadGraph(tx, actor.principal.workspaceId, { fresh: true });
  await tx.execute(sql`UPDATE field SET options = ${JSON.stringify({ ...f.options, ...next })}::jsonb WHERE id = ${f.id}`);
  // Stored values still come from the old inputs until recalculated, so operands keep checking those
  // sources.
  await keepPriorSourceTypes(tx, actor.principal.workspaceId, before);
  await bumpSchemaGeneration(tx, defs.id);
  invalidateTypeDefs(defs.id);
  await loadGraph(tx, actor.principal.workspaceId); // a loop (an input that reads this column) throws and rolls back
}

/**
 * An AI column sends its inputs' data to the provider for every record, so whoever adds or changes one
 * must read every board those inputs read, transitively through lookups and rollups. An admin who can't
 * see a private board can't configure a column that reads it. The refusal names no board.
 */
export async function assertMayConfigureAiColumn(tx: Tx, actor: Actor, fieldId: Id): Promise<void> {
  const node = (await loadGraph(tx, actor.principal.workspaceId, { fresh: true })).nodes.get(fieldId);
  if (!node || node.type !== "ai") return;
  const types = [...new Set([node.typeId, ...node.naturalTypes])];
  const boards = await rows<{ id: Id }>(tx, sql`
    SELECT id FROM board WHERE workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL
      AND object_type_id = ANY(ARRAY[${sql.join(types.map((t) => sql`${t}`), sql`, `)}]::uuid[])`);
  const scope = await loadAccessScope(tx, actor);
  if (boards.some((b) => !scope.grants.has(b.id)))
    throw new DomainError("forbidden", "An AI column sends what it reads to the AI provider, so it can read only boards you can read yourself: one of its inputs reaches records you can't see.", { reason: "ai_inputs_unreadable" });
}

const isAdminApprover = (actor: Actor) => actor.principal.role === "admin" && capabilitiesOf(actor).has("config.approve");

/** True only when all of them are private. */
async function ownsEveryBoard(tx: Tx, actor: Actor, defs: ObjectTypeDef): Promise<boolean> {
  const boards = await rows<{ owner_id: Id; visibility: string }>(tx, sql`SELECT owner_id, visibility FROM board WHERE object_type_id = ${defs.id} AND archived_at IS NULL`);
  return boards.length > 0 && boards.every((b) => b.visibility === "private" && b.owner_id === actor.principal.id);
}

const NOT_YOURS = "Only a manager can run an AI column over its records here, from the app.";

/** Who may run a column-wide computation: an admin in the app, or the owner of every board the type is on, all private. */
async function assertColumnAuthority(tx: Tx, actor: Actor, defs: ObjectTypeDef): Promise<void> {
  if (isAdminApprover(actor)) return requireUiApproval(actor);
  requireUiRecentAuth(actor);
  if (!(await ownsEveryBoard(tx, actor, defs))) throw new DomainError("forbidden", NOT_YOURS);
}

/**
 * The counts cover every board of the type, private ones included, so they are for the people who decide a
 * run, never for every reader of one board. In the app only.
 */
export async function mayRunColumn(tx: Tx, actor: Actor, defs: ObjectTypeDef): Promise<boolean> {
  if (actor.channel !== "ui") return false;
  return isAdminApprover(actor) || ownsEveryBoard(tx, actor, defs);
}

async function aiColumnOf(tx: Tx, actor: Actor, fieldId: Id): Promise<{ defs: ObjectTypeDef; field: FieldDef }> {
  const row = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM field WHERE id = ${fieldId} AND workspace_id = ${actor.principal.workspaceId} AND dropped_at IS NULL AND archived_at IS NULL`);
  if (!row) throw notFound("field");
  const defs = await loadTypeDefs(tx, row.object_type_id);
  const field = defs.fields.find((f) => f.id === fieldId);
  if (!field || !isAiColumn(field)) throw notFound("field");
  // A type whose boards the person reads none of is one they don't know about.
  const scope = await loadAccessScope(tx, actor);
  if (![...scope.grants.keys()].some((b) => scope.boards.get(b)?.objectTypeId === defs.id) && !isSystem(actor)) throw notFound("field");
  return { defs, field };
}

export type RecomputeScope = "missing" | "failed" | "stale" | "all";

export interface BackfillInfo {
  /** Live records of the type (the column is the type's, on every board of it). */
  records: number;
  /** With a good value now; with an error value; never computed. */
  computed: number;
  failed: number;
  missing: number;
  /** Of the computed ones, those made with an older set-up (another instruction, labels, inputs or tier). */
  stale: number;
  wouldCompute: Record<RecomputeScope, number>;
  quota: { cap: number; used: number; left: number };
  /** Why nothing would run now (AI off, switched off, AI columns off), or null. */
  blocked: string | null;
}

const olderSetUp = (f: FieldDef, v = "v") =>
  sql`(${sql.raw(v)}.outcome = 'ok' AND (${sql.raw(v)}.prompt_version <> ${aiPromptVersion(f)} OR ${sql.raw(v)}.tier <> ${aiTierOf(f)}))`;

export async function aiColumnBackfill(actor: Actor, fieldId: Id): Promise<BackfillInfo> {
  return withReadSnapshot(async (tx) => {
    const { defs, field } = await aiColumnOf(tx, actor, fieldId);
    if (!(await mayRunColumn(tx, actor, defs))) throw new DomainError("forbidden", NOT_YOURS);
    const c = await one<{ records: number; computed: number; failed: number; stale: number }>(tx, sql`
      SELECT count(*)::int AS records,
             count(*) FILTER (WHERE v.outcome = 'ok')::int AS computed,
             count(*) FILTER (WHERE v.outcome IS NOT NULL AND v.outcome <> 'ok')::int AS failed,
             count(*) FILTER (WHERE ${olderSetUp(field)})::int AS stale
      FROM ${sql.identifier(defs.tableName)} r LEFT JOIN ai_value v ON v.record_id = r.id AND v.field_id = ${field.id}
      WHERE r.archived_at IS NULL`);
    const settings = await loadAiSettings(tx, actor.principal.workspaceId);
    const used = await quotaUsed(tx, actor.principal.workspaceId, "column_day", actor.principal.workspaceId);
    const records = c?.records ?? 0, computed = c?.computed ?? 0, failed = c?.failed ?? 0, stale = c?.stale ?? 0;
    const missing = records - computed - failed;
    return {
      records, computed, failed, missing, stale,
      wouldCompute: { missing, failed: failed + missing, stale, all: records },
      quota: { cap: settings.caps.columnDaily, used, left: Math.max(0, settings.caps.columnDaily - used) },
      blocked: admissionRefusal(settings, "column", aiMode())?.message ?? null,
    };
  });
}

/** For "all", every input hash is forgotten too, so each record is called again. */
export async function recomputeAiColumn(actor: Actor, input: { fieldId: Id; scope: RecomputeScope }): Promise<{ queued: number }> {
  return withCommandTx(async (tx) => {
    const { defs, field } = await aiColumnOf(tx, actor, input.fieldId);
    await assertColumnAuthority(tx, actor, defs);
    const settings = await loadAiSettings(tx, actor.principal.workspaceId);
    const no = admissionRefusal(settings, "column", aiMode());
    if (no) throw invalid(no.message, { code: no.code });
    const which = input.scope === "all" ? sql`true`
      : input.scope === "failed" ? sql`(v.outcome IS NULL OR v.outcome <> 'ok')`
      : input.scope === "stale" ? olderSetUp(field)
      : sql`v.outcome IS NULL`;
    const ids = (await rows<{ id: Id }>(tx, sql`
      SELECT r.id FROM ${sql.identifier(defs.tableName)} r LEFT JOIN ai_value v ON v.record_id = r.id AND v.field_id = ${field.id}
      WHERE r.archived_at IS NULL AND ${which} ORDER BY r.id`)).map((r) => r.id);
    if (input.scope === "all") await tx.execute(sql`UPDATE ai_value SET input_hash = NULL WHERE field_id = ${field.id}`);
    await markDirty(tx, actor.principal.workspaceId, ids.map((r) => ({ r, f: field.id })));
    // A column-wide run spends up to the day's cap.
    await aiSecurityEvent(tx, { kind: "ai_column.recomputed", actor, subjectRef: field.key, detail: { scope: input.scope, queued: ids.length } });
    return { queued: ids.length };
  });
}

/** Single values one person may ask to compute again per UTC day. */
export const MANUAL_RECOMPUTE_DAILY = 100;

/**
 * Takes a unit of the person's own daily allowance before anything is queued, so one editor can't spend
 * the workspace's AI quota a click at a time.
 */
export async function recomputeAiValue(actor: Actor, input: { recordId: Id; field: string }): Promise<void> {
  if (!isSystem(actor)) requireUiRecentAuth(actor);
  await withCommandTx(async (tx) => {
    const { scope, defs, rec, view } = await lockForWrite({ tx, actor }, input.recordId);
    const field = defs.fields.find((f) => (f.key === input.field || f.id === input.field) && !f.archivedAt);
    if (!field || !isAiColumn(field)) throw invalid(`"${input.field}" isn't an AI column of ${defs.name}.`);
    assertCanWrite(scope, "update", view, view);
    const set = rec.sources.get(field.id);
    if (set && (await hiddenSets(tx, scope, [set])).has(set)) throw new DomainError("forbidden", "You can't recompute a value you can't see.");
    const settings = await loadAiSettings(tx, actor.principal.workspaceId);
    const no = admissionRefusal(settings, "column", aiMode());
    if (no) throw invalid(no.message, { code: no.code });
    if (!isSystem(actor)) await takeManualRecompute(tx, actor.principal.workspaceId, actor.principal.id, MANUAL_RECOMPUTE_DAILY);
    await tx.execute(sql`UPDATE ai_value SET input_hash = NULL WHERE record_id = ${rec.row.id} AND field_id = ${field.id}`);
    await markDirty(tx, actor.principal.workspaceId, [{ r: rec.row.id, f: field.id }]);
  });
}
