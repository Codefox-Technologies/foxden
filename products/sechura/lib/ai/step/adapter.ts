import { sql } from "drizzle-orm";
import { callModel } from "@/lib/ai/call";
import { cleanText, DEFAULT_TIER, type AiDataItem, type AiRefusal } from "@/lib/ai/contract";
import { takeQuota } from "@/lib/ai/quota";
import { commentOnRecord } from "@/lib/core/card/comments";
import { DomainError } from "@/lib/core/errors";
import { updateRecord, type CommandContext } from "@/lib/core/records/commands";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import type { ActionT, EffectAdapter, EffectContext, EffectOutcome } from "@/lib/automations/contract";
import { adapterFor, registerEffectAdapter } from "@/lib/automations/engine/adapters";
import { splitPath } from "@/lib/automations/engine/expr";
import { readRemoteContext } from "@/lib/automations/engine/run";
import { readRecordAs } from "@/lib/automations/engine/subject";
import { withAiWrite } from "./marks";
import type { Actor } from "@/lib/access/actor";
import {
  cleanStepText, inputLabel, stepAnswer, stepOutput, stepSystem, UPDATE_TEXT_MAX, UPDATES_INPUT, UPDATES_MAX, wholePath,
  type StepAnswer, type StepTarget,
} from "./prompt";

/**
 * `ai_step`'s effect adapter. AT LEAST ONCE.
 * execute holds no transaction across the call: inputs are read in one short snapshot AS THE AUTOMATION'S
 * SERVICE PRINCIPAL, so a record it can't read is not_found.
 * commit runs in the engine's outcome transaction: the answer lands through the ordinary commands and the
 * checkpoint commits with it, so a worker that dies first leaves nothing and only the committed attempt's
 * answer is kept.
 * The answer is outside data, at most 8 KB. Run views show that it was kept, never its words.
 */

type AiStep = Extract<ActionT, { kind: "ai_step" }>;

/** What an ai_step node keeps as its output (run_node and effect). */
export interface AiStepOutput {
  recordId: Id;
  as: string;
  task: string;
  tier: string;
  model: string | null;
  evaluated: boolean;
  callId: Id;
  inputTruncated: boolean;
  /** Characters of the answer kept. */
  chars: number;
  /** Outside data: read later as `{{step.<as>.<key>}}`; run views say "kept". */
  response: StepAnswer;
  /** Where commit put it (null: extract found nothing). */
  wrote?: { field: string } | { commentId: Id } | { emailDraftId: Id } | null;
}

/** The steps' own AI drafts are left out. */
async function recentUpdates(tx: Tx, actor: Actor, recordId: Id): Promise<Array<{ by: string; at: string; text: string }>> {
  const { readableCard } = await import("@/lib/core/card/access");
  await readableCard(tx, actor, recordId); // not_found unless the automation reads it
  const r = await rows<{ body: string; created_at: unknown; author_name: string }>(tx, sql`
    SELECT c.body, c.created_at, p.name AS author_name FROM comment c JOIN principal p ON p.id = c.author_id
    WHERE c.record_id = ${recordId} AND c.deleted_at IS NULL AND NOT c.ai_draft
    ORDER BY c.created_at DESC, c.id DESC LIMIT ${UPDATES_MAX}`);
  return r.reverse().map((c) => ({ by: c.author_name, at: new Date(String(c.created_at)).toISOString(), text: cleanText(c.body, UPDATE_TEXT_MAX).text }));
}

async function personNames(tx: Tx, workspaceId: Id, v: unknown): Promise<unknown> {
  const ids = (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");
  if (!ids.length) return v;
  const r = await rows<{ id: Id; name: string }>(tx, sql`
    SELECT id, name FROM principal WHERE workspace_id = ${workspaceId} AND id::text = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::text[])`);
  const names = ids.map((i) => r.find((x) => x.id === i)?.name ?? "someone");
  return Array.isArray(v) ? names : names[0];
}

/** A field archived or retyped since publish fails the step. */
export function targetOf(defs: ObjectTypeDef, a: Pick<AiStep, "output" | "task">): StepTarget {
  if ("draft" in a.output) return { kind: a.output.draft };
  const key = a.output.field;
  const f = defs.fields.find((x) => x.key === key && !x.archivedAt);
  if (!f) throw new DomainError("validation", `"${key}" is no longer a field of ${defs.name}.`);
  const maxChars = f.validation?.maxLength ?? (f.type === "long_text" ? 100_000 : 2_000);
  if (a.task === "classify") {
    const labels = (f.options.choices ?? []).filter((c) => !c.archived).map((c) => c.label);
    if (!labels.length) throw new DomainError("validation", `${f.name} has no labels to choose from.`);
    return { kind: "field", type: f.type, name: f.name, maxChars, labels };
  }
  return { kind: "field", type: f.type, name: f.name, maxChars };
}

interface Prepared { recordId: Id; automationId: Id; target: StepTarget; data: AiDataItem[] }

async function prepare(c: EffectContext, a: AiStep): Promise<Prepared> {
  const recordId = c.subject.recordId;
  if (!recordId) throw new DomainError("validation", "An AI step needs the run's record: this run has none.");
  const rec = await readRecordAs(c.tx, c.actor, recordId);
  const target = targetOf(rec.defs, a);
  const run = await one<{ automation_id: Id }>(c.tx, sql`SELECT automation_id FROM automation_run WHERE id = ${c.runId}`);
  const data: AiDataItem[] = [];
  for (const [i, input] of a.inputs.entries()) {
    const label = inputLabel(input, i);
    if (input.trim() === UPDATES_INPUT) {
      data.push({ label, value: await recentUpdates(c.tx, c.actor, recordId) });
      continue;
    }
    const path = wholePath(input);
    const [head, key] = path ? splitPath(path) : [null, undefined];
    if (head === "record" && key) {
      // A label reads better than a choice id; a person by name, not id. Values the principal can't read are null already.
      const f = rec.defs.fields.find((x) => x.key === key);
      if (rec.display.has(key)) { data.push({ label, value: rec.display.get(key) }); continue; }
      if (f && (f.type === "person" || f.type === "people")) { data.push({ label, value: await personNames(c.tx, c.workspaceId, rec.object[key]) }); continue; }
    }
    data.push({ label, value: await c.expr(input) });
  }
  return { recordId, automationId: run!.automation_id, target, data };
}

const refused = (r: AiRefusal): EffectOutcome => ({
  state: "failed", error: r.message, code: r.code,
  // A provider that failed or couldn't be reached is worth another attempt; nothing else is.
  retryable: r.code === "provider_error",
});

async function execute(ctx: EffectContext, a: AiStep): Promise<EffectOutcome> {
  const p = await readRemoteContext(ctx, (c) => prepare(c, a));
  const quota = await takeQuota({ feature: "step", principal: ctx.actor, automationId: p.automationId });
  if (!quota.ok) return refused(quota);
  const tier = a.tier ?? DEFAULT_TIER.step;
  const nodeId = ctx.effectId.split(":")[1]!;
  const r = await callModel({
    feature: "step", principal: ctx.actor, tier,
    system: stepSystem(a, p.target), data: p.data, output: stepOutput(a, p.target), quota: quota.ticket,
    refs: { automationId: p.automationId, runId: ctx.runId, nodeId, recordId: p.recordId }, requestId: ctx.effectId,
  });
  if (!r.ok) return refused(r);
  const response = stepAnswer(a, p.target, r.value);
  const output: AiStepOutput = {
    recordId: p.recordId, as: a.as, task: a.task, tier, model: r.model, evaluated: r.evaluated, callId: r.callId,
    inputTruncated: r.inputTruncated, chars: response.text.length, response,
  };
  return { state: "succeeded", output };
}

const cmd = (ctx: EffectContext): CommandContext => ({ tx: ctx.tx, actor: ctx.actor, cause: "automation", causeRef: `run:${ctx.runId}` });

async function commit(ctx: EffectContext, a: AiStep, outcome: EffectOutcome): Promise<EffectOutcome> {
  if (outcome.state !== "succeeded") return outcome;
  const out = outcome.output as AiStepOutput;
  const done = (wrote: AiStepOutput["wrote"]): EffectOutcome => ({ state: "succeeded", output: { ...out, wrote } });
  if ("field" in a.output) {
    if (out.response.value === null) return done(null); // extract found nothing: the field keeps its value
    // The value carries the AI-written mark (model, evaluated, when) until a person edits it.
    const field = a.output.field;
    const run = await one<{ automation_id: Id }>(ctx.tx, sql`SELECT automation_id FROM automation_run WHERE id = ${ctx.runId}`);
    await withAiWrite({ keys: new Map([[field, { evaluated: out.evaluated, model: out.model }]]), automationId: run!.automation_id, runId: ctx.runId },
      () => updateRecord(cmd(ctx), { recordId: out.recordId, set: { [field]: out.response.value } }));
    return done({ field });
  }
  if (a.output.draft === "comment") {
    const c = await commentOnRecord(cmd(ctx), { recordId: out.recordId, body: out.response.text, visibility: "internal" });
    await ctx.tx.execute(sql`UPDATE comment SET ai_draft = true WHERE id = ${c.id}`);
    return done({ commentId: c.id });
  }
  const to = a.output.to;
  const f = await one<{ id: Id }>(ctx.tx, sql`
    SELECT f.id FROM field f JOIN record_index r ON r.object_type_id = f.object_type_id
    WHERE r.id = ${out.recordId} AND f.key = ${to} AND f.archived_at IS NULL`);
  if (!f) throw new DomainError("validation", `"${to}" is no longer a field of this record.`);
  const id = newId();
  const run = await one<{ automation_id: Id }>(ctx.tx, sql`SELECT automation_id FROM automation_run WHERE id = ${ctx.runId}`);
  const subject = cleanStepText(out.response.subject ?? "").slice(0, 200) || "(no subject)";
  const ins = await rows<{ id: Id }>(ctx.tx, sql`
    INSERT INTO ai_email_draft (id, workspace_id, record_id, automation_id, run_id, effect_id, to_field_id, subject, body, evaluated, model)
    VALUES (${id}, ${ctx.workspaceId}, ${out.recordId}, ${run!.automation_id}, ${ctx.runId}, ${ctx.effectId}, ${f.id},
            ${subject}, ${out.response.text}, ${out.evaluated}, ${out.model ? out.model.slice(0, 200) : null})
    ON CONFLICT (effect_id) DO NOTHING RETURNING id`);
  return done({ emailDraftId: ins[0]?.id ?? (await one<{ id: Id }>(ctx.tx, sql`SELECT id FROM ai_email_draft WHERE effect_id = ${ctx.effectId}`))!.id });
}

export const aiStepAdapter: EffectAdapter<"ai_step"> = {
  kinds: ["ai_step"],
  guarantee: "at_least_once",
  execute: (ctx, a) => execute(ctx, a),
  commit: (ctx, a, outcome) => commit(ctx, a, outcome),
};

/** Never replaces an adapter someone else registered (test fakes). */
export function registerAiStepAdapter(): void {
  if (!adapterFor("ai_step")) registerEffectAdapter(aiStepAdapter as EffectAdapter);
}
