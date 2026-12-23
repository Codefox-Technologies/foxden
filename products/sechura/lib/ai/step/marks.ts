import { AsyncLocalStorage } from "node:async_hooks";
import { sql } from "drizzle-orm";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import { isComputed } from "@/lib/core/fields/registry";
import { registerWriteHook, type RecordChange } from "@/lib/core/records/hooks";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { rows, type Tx } from "@/lib/db/tx";
import { splitPath, templatePaths } from "@/lib/automations/engine/expr";
import { aiColumnTexts } from "@/lib/ai/columns/read";
import type { Plan } from "@/lib/automations/engine/plan";
import { emitProjection } from "@/lib/portal/projection";

/**
 * The "AI-written" mark. A value an ai_step wrote, or an automation copied from AI text, carries the
 * model, whether it was evaluated, and when. The mark holds until a person edits that field (read from
 * record_event at check time); an automation's later write leaves it.
 * External sends, generated documents and client surfaces read it.
 * AI text never becomes an address, a person, a link or a record's title: a write that would put it there
 * fails `ai_target`.
 */

export const AI_TARGET = "ai_target";

export interface AiText { evaluated: boolean; model: string | null }
const join = (a: AiText | null, b: AiText): AiText => (a ? { evaluated: a.evaluated && b.evaluated, model: a.model ?? b.model } : b);

/** Field types AI text never lands in: a recipient, a link or a record pick. */
export const NOT_FOR_AI_TEXT: ReadonlySet<string> = new Set(["email", "url", "person", "people", "link"]);

/**
 * The field keys an automation write fills from AI text (`title` for a created record's title). The write
 * hook marks exactly those fields.
 */
export interface AiWrite { keys: ReadonlyMap<string, AiText>; automationId: Id; runId: Id }

// On globalThis, like the write hooks: every bundle's copy of this module must share one store.
const g = globalThis as unknown as { __sechuraAiWrite?: AsyncLocalStorage<AiWrite>; __sechuraAiMarkHook?: () => void };
const store: AsyncLocalStorage<AiWrite> = (g.__sechuraAiWrite ??= new AsyncLocalStorage<AiWrite>());

export function withAiWrite<T>(w: AiWrite | null, fn: () => Promise<T>): Promise<T> {
  return w && w.keys.size ? store.run(w, fn) : fn();
}

const refuse = (where: string) => new DomainError("validation",
  `AI-written text never goes into ${where}: an address, a person, a link or a title is never a model's to choose.`, { reason: AI_TARGET });

/** Does nothing unless an automation is writing AI text. */
export async function aiMarkWriteHook(tx: Tx, change: RecordChange): Promise<void> {
  const w = store.getStore();
  if (!w || change.actor.principal.kind !== "automation") return;
  const titleSet = change.before ? change.before.title !== change.record.title : change.kind === "created";
  if (titleSet && w.keys.has("title")) throw refuse("a record's title");
  if (!change.touchedFieldIds.length) return;
  const fs = await rows<{ id: Id; key: string; type: string; name: string }>(tx, sql`
    SELECT id, key, type, name FROM field WHERE id = ANY(ARRAY[${sql.join(change.touchedFieldIds.map((f) => sql`${f}`), sql`, `)}]::uuid[])`);
  const hits = fs.filter((f) => w.keys.has(f.key));
  const bad = hits.find((f) => NOT_FOR_AI_TEXT.has(f.type));
  if (bad) throw refuse(bad.name);
  for (const f of hits) {
    const t = w.keys.get(f.key)!;
    await tx.execute(sql`
      INSERT INTO ai_value_mark (record_id, field_id, workspace_id, event_id, evaluated, model, automation_id, run_id)
      VALUES (${change.record.id}, ${f.id}, ${change.record.workspaceId}, ${change.eventId}, ${t.evaluated}, ${t.model ? t.model.slice(0, 200) : null}, ${w.automationId}, ${w.runId})
      ON CONFLICT (record_id, field_id) DO UPDATE SET event_id = EXCLUDED.event_id, evaluated = EXCLUDED.evaluated, model = EXCLUDED.model,
        automation_id = EXCLUDED.automation_id, run_id = EXCLUDED.run_id, written_at = now()`);
  }
  // The write's own projection ran before this hook, while the value had no mark.
  if (hits.length) await emitProjection(tx, { kind: "records", workspaceId: change.record.workspaceId, recordIds: [change.record.id], cause: "ai_mark" });
}

/**
 * A person's duplicate carries the source's live marks, dated by the copy's own write (`eventId`), so only
 * a later edit of the copy ends them: copying is not reviewing. An automation's `duplicate` is marked
 * through the write hook instead.
 */
export async function copyAiMarks(tx: Tx, input: { workspaceId: Id; from: Id; to: Id; keys: Iterable<string>; eventId: number }): Promise<void> {
  const keys = new Set(input.keys);
  if (!keys.size) return;
  const live = await aiMarksOf(tx, input.workspaceId, new Map([[input.from, keys]]));
  const liveKeys = [...live.keys()].map((k) => k.slice(k.indexOf(":") + 1));
  if (!liveKeys.length) return;
  await tx.execute(sql`
    INSERT INTO ai_value_mark (record_id, field_id, workspace_id, event_id, evaluated, model, automation_id, run_id)
    SELECT ${input.to}, m.field_id, m.workspace_id, ${input.eventId}, m.evaluated, m.model, m.automation_id, m.run_id
    FROM ai_value_mark m JOIN field f ON f.id = m.field_id
    WHERE m.record_id = ${input.from} AND f.key = ANY(ARRAY[${sql.join(liveKeys.map((k) => sql`${k}`), sql`, `)}]::text[])
    ON CONFLICT (record_id, field_id) DO UPDATE SET event_id = EXCLUDED.event_id, evaluated = EXCLUDED.evaluated, model = EXCLUDED.model,
      automation_id = EXCLUDED.automation_id, run_id = EXCLUDED.run_id, written_at = now()`);
  // The copy was projected when it was created, before its marks existed.
  await emitProjection(tx, { kind: "records", workspaceId: input.workspaceId, recordIds: [input.to], cause: "ai_mark" });
}

export function registerAiMarkHook(): void {
  g.__sechuraAiMarkHook ??= registerWriteHook(aiMarkWriteHook);
}

const pathsOf = (v: unknown): Array<[string, string | undefined]> => {
  try { return typeof v === "string" && v.includes("{{") ? templatePaths(v).map(splitPath) : []; } catch { return []; }
};

/**
 * Live marks on `${recordId}:${fieldKey}`, judged on the value as it is now. A computed field carries
 * marks through its provenance. A mark a person has edited past is gone.
 */
export async function aiMarksOf(tx: Tx, workspaceId: Id, wanted: ReadonlyMap<Id, ReadonlySet<string>>): Promise<Map<string, AiText>> {
  const out = new Map<string, AiText>();
  // A workspace with no mark answers in one indexed probe.
  if (!wanted.size || !(await rows(tx, sql`SELECT 1 FROM ai_value_mark WHERE workspace_id = ${workspaceId} LIMIT 1`)).length) return out;
  const groups: Array<{ at: string; recs: Id[]; fields: Id[]; set?: string }> = [];
  for (const [recordId, keys] of wanted) {
    const typeId = await typeOfRecord(tx, workspaceId, recordId);
    if (!typeId) continue;
    const defs = await loadTypeDefs(tx, typeId);
    const fields = [...keys].map((k) => defs.fields.find((f) => f.key === k)).filter((f): f is NonNullable<typeof f> => !!f);
    const computed = fields.filter((f) => isComputed(f));
    const loaded = computed.length ? (await loadRecords(tx, defs, [recordId]))[0] : undefined;
    for (const f of fields) {
      if (!isComputed(f)) { groups.push({ at: `${recordId}:${f.key}`, recs: [recordId], fields: [f.id] }); continue; }
      const set = loaded?.sources.get(f.id);
      if (set) groups.push({ at: `${recordId}:${f.key}`, recs: [recordId], fields: [], set });
    }
  }
  const setIds = [...new Set(groups.map((x) => x.set).filter((s): s is string => !!s))];
  if (setIds.length) {
    const list = sql`ARRAY[${sql.join(setIds.map((i) => sql`${i}`), sql`, `)}]::bigint[]`;
    const recs = await rows<{ set_id: string; record_id: Id }>(tx, sql`SELECT set_id::text, record_id FROM computed_source_record WHERE set_id = ANY(${list})`);
    const fields = await rows<{ set_id: string; field_id: Id }>(tx, sql`SELECT set_id::text, field_id FROM computed_source_field WHERE set_id = ANY(${list})`);
    for (const x of groups) {
      if (!x.set) continue;
      x.recs.push(...recs.filter((r) => r.set_id === x.set).map((r) => r.record_id));
      x.fields.push(...fields.filter((r) => r.set_id === x.set).map((r) => r.field_id));
    }
  }
  const allRecs = [...new Set(groups.flatMap((x) => x.recs))];
  const allFields = [...new Set(groups.flatMap((x) => x.fields))];
  if (!allRecs.length || !allFields.length) return out;
  const marks = await rows<{ record_id: Id; field_id: Id; evaluated: boolean; model: string | null }>(tx, sql`
    SELECT m.record_id, m.field_id, m.evaluated, m.model FROM ai_value_mark m
    WHERE m.workspace_id = ${workspaceId}
      AND m.record_id = ANY(ARRAY[${sql.join(allRecs.map((r) => sql`${r}`), sql`, `)}]::uuid[])
      AND m.field_id = ANY(ARRAY[${sql.join(allFields.map((f) => sql`${f}`), sql`, `)}]::uuid[])
      AND NOT EXISTS (
        SELECT 1 FROM record_event_field ef JOIN record_event e ON e.id = ef.event_id
        WHERE ef.field_id = m.field_id AND ef.event_id > m.event_id AND e.record_id = m.record_id
          AND e.principal_kind IN ('member', 'guest', 'client'))`);
  for (const x of groups) {
    const recs = new Set(x.recs);
    const fields = new Set(x.fields);
    let t: AiText | null = null;
    for (const m of marks) if (recs.has(m.record_id) && fields.has(m.field_id)) t = join(t, { evaluated: m.evaluated, model: m.model });
    if (t) out.set(x.at, t);
  }
  return out;
}

/**
 * Joins both halves, keyed `${recordId}:${fieldKey}`: an AI step's mark and an AI column's value, each
 * through computed provenance too.
 */
export async function aiTextOfValues(tx: Tx, workspaceId: Id, wanted: ReadonlyMap<Id, ReadonlySet<string>>): Promise<Map<string, AiText>> {
  const out = await aiMarksOf(tx, workspaceId, wanted);
  for (const [k, t] of await aiColumnTexts(tx, workspaceId, wanted)) out.set(k, join(out.get(k) ?? null, t));
  return out;
}

export interface ReadAt {
  tx: Tx; workspaceId: Id; runId: Id; plan: Plan;
  subject: { recordId: Id | null; item: { kind: string; id: Id } | null };
}

/** For each named template value of a step, the AI text it reads (absent: none). */
export async function aiTextReads(at: ReadAt, texts: Readonly<Record<string, unknown>>): Promise<Map<string, AiText>> {
  const out = new Map<string, AiText>();
  const byKey = Object.entries(texts).map(([k, v]) => [k, pathsOf(v)] as const).filter(([, p]) => p.length);
  if (!byKey.length) return out;
  const aiNames = new Set(at.plan.nodes.flatMap((n) => (n.action.kind === "ai_step" ? [n.action.as] : [])));
  const stepOf = (head: string) => (head.startsWith("step.") && aiNames.has(head.slice(5)) ? head.slice(5) : null);
  const recOf = (head: string): Id | null =>
    head === "record" ? at.subject.recordId : head === "item" && at.subject.item?.kind === "record" ? at.subject.item.id : null;

  let steps = new Map<string, AiText>();
  if (byKey.some(([, ps]) => ps.some(([h]) => stepOf(h)))) {
    steps = new Map((await rows<{ step_as: string; evaluated: boolean | null; model: string | null }>(at.tx, sql`
      SELECT output->>'as' AS step_as, (output->>'evaluated')::boolean AS evaluated, output->>'model' AS model FROM run_node
      WHERE run_id = ${at.runId} AND kind = 'ai_step' AND state = 'succeeded'`)).map((r) => [r.step_as, { evaluated: r.evaluated === true, model: r.model }]));
  }
  const wanted = new Map<Id, Set<string>>();
  for (const [, ps] of byKey) for (const [h, k] of ps) {
    const r = recOf(h);
    if (r && k) { if (!wanted.has(r)) wanted.set(r, new Set()); wanted.get(r)!.add(k); }
  }
  const marks = wanted.size ? await aiTextOfValues(at.tx, at.workspaceId, wanted) : new Map<string, AiText>();
  for (const [key, ps] of byKey) {
    let t: AiText | null = null;
    for (const [h, k] of ps) {
      const s = stepOf(h);
      // An answer that wasn't committed can't be read anyway (the render fails); count it as unevaluated.
      if (s) { t = join(t, steps.get(s) ?? { evaluated: false, model: null }); continue; }
      const r = recOf(h);
      const m = r && k ? marks.get(`${r}:${k}`) : undefined;
      if (m) t = join(t, m);
    }
    if (t) out.set(key, t);
  }
  return out;
}

/**
 * Of these (record, field key) values, the ones a client must see blank: AI step text no evaluated model
 * wrote. A person's edit ends the mark. Exposure itself is the projection's own check.
 */
export async function aiValuesBlankForClients(tx: Tx, workspaceId: Id, values: ReadonlyArray<{ recordId: Id; fieldKey: string }>): Promise<Set<string>> {
  const wanted = new Map<Id, Set<string>>();
  for (const v of values) { if (!wanted.has(v.recordId)) wanted.set(v.recordId, new Set()); wanted.get(v.recordId)!.add(v.fieldKey); }
  const marks = await aiMarksOf(tx, workspaceId, wanted);
  return new Set([...marks].filter(([, m]) => !m.evaluated).map(([k]) => k));
}
