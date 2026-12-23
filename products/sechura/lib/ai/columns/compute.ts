import { sql } from "drizzle-orm";
import type { FieldDef, Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import type { AiDestination, AiMode, AiRefusalCode, AiSettings, AiTier } from "../contract";
import { admissionRefusal } from "../settings";
import { aiPromptVersion, aiTierOf } from "./define";
import { aiRequestParts, inputHash, type AiRequestParts } from "./prompt";

/**
 * An AI column inside the compute worker's pass, without a model call and inside the pass's transaction:
 * reuse: the input hash equals a good stored value's, so no call and no quota;
 * refuse: AI is off for any reason, so the value settles at once as an error value (never a wait);
 * defer: the row goes to the `ai` queue and stays dirty, so readers that settle on it wait.
 * `computed_dirty.ai_since` marks the hand-off: the compute loops leave the row alone until the job
 * settles it, or hand it again after AI_HANDOFF_STALE (the job died).
 */

export const AI_HANDOFF_STALE = "10 minutes";

export interface AiValueMeta {
  inputHash: Buffer | null;
  promptVersion: string;
  tier: AiTier;
  mode: AiDestination | null;
  model: string | null;
  evaluated: boolean;
  callId: Id | null;
  /** `ok`, or the refusal code of an error value. */
  outcome: "ok" | AiRefusalCode;
}

export interface StoredAiValue { inputHash: Buffer | null; outcome: string; promptVersion: string; tier: AiTier; mode: AiDestination | null; model: string | null; evaluated: boolean; callId: Id | null }

export async function loadAiValue(tx: Tx, recordId: Id, fieldId: Id): Promise<StoredAiValue | null> {
  const r = await one<{ input_hash: Buffer | null; outcome: string; prompt_version: string; tier: AiTier; mode: AiDestination | null; model: string | null; evaluated: boolean; call_id: Id | null }>(tx, sql`
    SELECT input_hash, outcome, prompt_version, tier, mode, model, evaluated, call_id FROM ai_value WHERE record_id = ${recordId} AND field_id = ${fieldId}`);
  return r ? { inputHash: r.input_hash ? Buffer.from(r.input_hash) : null, outcome: r.outcome, promptVersion: r.prompt_version, tier: r.tier, mode: r.mode, model: r.model, evaluated: r.evaluated, callId: r.call_id } : null;
}

export type AiPassResult =
  | { kind: "defer" }
  | { kind: "reuse"; meta: AiValueMeta }
  | { kind: "refuse"; message: string; meta: AiValueMeta };

/** `stored` holds the pass's current values, inputs computed earlier in it included. */
export async function aiInPass(
  tx: Tx, input: { defs: ObjectTypeDef; field: FieldDef; recordId: Id; title: string; boardId: Id; stored: Map<Id, unknown>; settings: AiSettings; mode: AiMode },
): Promise<AiPassResult> {
  const { field, settings } = input;
  const tier = aiTierOf(field);
  const parts = await aiRequestParts(tx, input.defs, field, { title: input.title, boardId: input.boardId, stored: input.stored });
  const hash = inputHash(field, parts, settings.caps.promptBytes[tier], tier);
  const prior = await loadAiValue(tx, input.recordId, field.id);
  if (prior && prior.outcome === "ok" && prior.inputHash?.equals(hash)) {
    return { kind: "reuse", meta: { ...prior, outcome: "ok", inputHash: hash } };
  }
  const no = admissionRefusal(settings, "column", input.mode);
  if (no) return { kind: "refuse", message: no.message, meta: refusedMeta(field, no.code) };
  return { kind: "defer" };
}

export const refusedMeta = (field: FieldDef, code: AiRefusalCode): AiValueMeta => ({
  inputHash: null, promptVersion: aiPromptVersion(field), tier: aiTierOf(field), mode: null, model: null, evaluated: false, callId: null, outcome: code,
});

/** Keeps ai_value in step with a value just published. */
export async function saveAiValue(tx: Tx, workspaceId: Id, recordId: Id, fieldId: Id, m: AiValueMeta): Promise<void> {
  await tx.execute(sql`
    INSERT INTO ai_value (record_id, field_id, workspace_id, input_hash, prompt_version, tier, mode, model, evaluated, call_id, outcome, computed_at)
    VALUES (${recordId}, ${fieldId}, ${workspaceId}, ${m.inputHash}, ${m.promptVersion}, ${m.tier}, ${m.mode}, ${m.model}, ${m.evaluated}, ${m.callId}, ${m.outcome}, now())
    ON CONFLICT (record_id, field_id) DO UPDATE SET
      input_hash = EXCLUDED.input_hash, prompt_version = EXCLUDED.prompt_version, tier = EXCLUDED.tier, mode = EXCLUDED.mode,
      model = EXCLUDED.model, evaluated = EXCLUDED.evaluated, call_id = EXCLUDED.call_id, outcome = EXCLUDED.outcome, computed_at = now()`);
}

export async function saveAiEventMeta(tx: Tx, eventId: number, entries: Array<{ fieldId: Id; meta: AiValueMeta }>): Promise<void> {
  if (!entries.length) return;
  await tx.execute(sql`
    INSERT INTO ai_value_event (event_id, field_id, prompt_version, tier, model, evaluated, outcome)
    VALUES ${sql.join(entries.map((e) => sql`(${eventId}, ${e.fieldId}, ${e.meta.promptVersion}, ${e.meta.tier}, ${e.meta.model}, ${e.meta.evaluated}, ${e.meta.outcome})`), sql`, `)}`);
}

/**
 * Marks rows not already handed (or handed so long ago that the job is taken for dead) and returns those.
 * The job carries the hand-off instant, so a superseded one stands down.
 */
export async function handOff(tx: Tx, recordId: Id, fieldIds: Id[]): Promise<Array<{ fieldId: Id; since: string }>> {
  if (!fieldIds.length) return [];
  return (await rows<{ field_id: Id; since: string }>(tx, sql`
    UPDATE computed_dirty SET ai_since = clock_timestamp()
    WHERE record_id = ${recordId} AND field_id = ANY(ARRAY[${sql.join(fieldIds.map((f) => sql`${f}`), sql`, `)}]::uuid[])
      AND (ai_since IS NULL OR ai_since < clock_timestamp() - ${AI_HANDOFF_STALE}::interval)
    RETURNING field_id, to_char(ai_since AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS since`)).map((r) => ({ fieldId: r.field_id, since: r.since }));
}

export type { AiRequestParts };
