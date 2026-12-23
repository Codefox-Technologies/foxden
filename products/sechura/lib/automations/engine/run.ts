import { sql } from "drizzle-orm";
import type { JobRow } from "@codefox/shared/jobs/outbox.ts";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError, isDomainError } from "@/lib/core/errors";
import { isComputed } from "@/lib/core/fields/registry";
import { todayIn } from "@/lib/core/query/list";
import { createRecord } from "@/lib/core/records/commands";
import { getRecord } from "@/lib/core/records/read";
import type { Condition } from "@/lib/core/query/ast";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, withCommandTx, withReadSnapshot, type Tx } from "@/lib/db/tx";
import { queuePush } from "@/lib/push/queue";
import { newId } from "@/lib/ids";
import { enqueueJob, type JobQueue } from "@/lib/jobs/service";
import type { ActionT, EffectAdapter, EffectContext, EffectGuarantee, EffectOutcome, TriggerEvent } from "../contract";
import { effectId as makeEffectId, FOR_EACH_CAP } from "../contract";
import { registerLocalAdapters, unlessTaken } from "../adapters/local";
import { adapterFor } from "./adapters";
import { conditionHolds, eventFacts, filterRecords, resolveEventLeaves } from "./conditions";
import { addBusinessDays, evaluate, ExprError, type ExprScope } from "./expr";
import { messageIdFor, nodeJobKey, waitDueKey, waitTimeoutKey } from "./keys";
import { after, enclosingForEach, END, enter, isEnd, locate, type Cursor, type Plan, type PlanNode } from "./plan";
import { rowMatches } from "./rowcond";
import { readRecordAs, readRowAs, systemRows } from "./subject";
import { inboundPayloadOf, triggerFieldsOf } from "@/lib/inbound/events";
import { loadAccessScope } from "@/lib/access/boards";
import { notifiable } from "@/lib/core/card/access";
import { wantsNotice } from "@/lib/core/preferences/keys";
import { notificationPrefsOf } from "@/lib/core/preferences/store";
import { loadRecords } from "@/lib/core/records/rows";
import { listRecords } from "@/lib/core/query/list";
import { EMAIL_LOOKUP_REFUSED, lookupValue, payloadItems, snapshotTooLarge } from "./payload";
import { AI_EXTERNAL_SEND, aiExternalSendRefusal } from "@/lib/ai/step/leave";
import { AI_TARGET, aiTextReads, withAiWrite, type AiWrite } from "@/lib/ai/step/marks";

/**
 * For a local action or flow node ONE transaction holds the run row lock, the job's lease (under FOR
 * UPDATE), the effect, the `run_node` checkpoint and the next node's job: a crash before commit leaves
 * nothing, and a retry after commit finds the checkpoint and does nothing.
 * A remote adapter is two transactions around the call: `sending` is committed first, the outcome after.
 * What a retry does with a `sending` effect is the adapter's guarantee. The call itself holds NO
 * transaction, so `ctx.tx` throws there.
 * The automation's service principal is loaded fresh for each node, so a revoked grant fails the action.
 */

/** Test-only fault injection. Never set in production code. */
export interface EngineFaults {
  /** Inside the node's transaction, after the local effect ran, before the checkpoint commits. */
  afterEffect?: (at: { runId: Id; nodeId: string; iteration: number; kind: string }) => Promise<void> | void;
  /** After a remote adapter returned, before its outcome is committed. */
  afterRemote?: (at: { runId: Id; nodeId: string; iteration: number; kind: string }) => Promise<void> | void;
}
const gf = globalThis as unknown as { __sechuraEngineFaults?: EngineFaults };
export const engineFaults: EngineFaults = (gf.__sechuraEngineFaults ??= {});

export class LeaseLost extends Error {
  constructor(jobId: string) { super(`lease lost on ${jobId}`); this.name = "LeaseLost"; }
}

export interface RunRow {
  id: Id; workspace_id: Id; automation_id: Id; version: number; config_revision: string; event: TriggerEvent;
  record_id: Id | null; state: string; source_event_id: string; causal_root: string; depth: number;
}

export async function lockRun(tx: Tx, runId: Id): Promise<RunRow | undefined> {
  return one<RunRow>(tx, sql`SELECT * FROM automation_run WHERE id = ${runId} FOR UPDATE`);
}

/** The row stays locked until commit, so the reaper can't take the job mid-commit. */
export async function holdLease(tx: Tx, job: JobRow | undefined): Promise<void> {
  if (!job) return;
  const r = await one(tx, sql`
    SELECT 1 FROM job_outbox WHERE id = ${job.id} AND status = 'running' AND locked_by = ${job.lockedBy}
      AND lease_generation = ${job.leaseGeneration} FOR UPDATE`);
  if (!r) throw new LeaseLost(job.id);
}

const leaseToken = (job: JobRow | undefined) => (job ? `${job.lockedBy}:${job.leaseGeneration}` : "direct");

export async function loadPlan(tx: Tx, automationId: Id, version: number): Promise<Plan> {
  const v = await one<{ plan: Plan }>(tx, sql`SELECT plan FROM automation_version WHERE automation_id = ${automationId} AND version = ${version}`);
  if (!v) throw new Error(`automation ${automationId} has no version ${version}`);
  return v.plan;
}

/**
 * `items` are ids or, for an inbound event's list, the flattened entries themselves: the event may since
 * have expired.
 */
type ItemKind = "record" | "time_entry" | "booking" | "payload";
interface ForEachSet { items: unknown[]; kind: ItemKind }
async function forEachSets(tx: Tx, runId: Id): Promise<Map<string, ForEachSet>> {
  const r = await rows<{ node_id: string; output: ForEachSet }>(tx, sql`
    SELECT node_id, output FROM run_node WHERE run_id = ${runId} AND kind = 'for_each' AND iteration = 0 AND state = 'succeeded'`);
  return new Map(r.map((x) => [x.node_id, x.output]));
}

async function counter(tx: Tx, runId: Id): Promise<(id: string) => number> {
  const sets = await forEachSets(tx, runId);
  return (id) => sets.get(id)?.items.length ?? 0;
}

/** A render holds its worker loop for up to 30 s, so it never runs ahead of `default`'s notifications. */
const NODE_QUEUE: Partial<Record<string, JobQueue>> = { render_document: "documents", ai_step: "ai" }; // A model call waits on the `ai` loops
export const nodeQueue = (plan: Plan, nodeId: string): JobQueue | undefined => NODE_QUEUE[locate(plan, nodeId)?.node.action.kind ?? ""];

/** Moves the run to `next`: enqueue that node's job, or finish the run. */
export async function advance(tx: Tx, run: RunRow, next: Cursor, plan: Plan): Promise<void> {
  if (isEnd(next)) {
    await tx.execute(sql`UPDATE automation_run SET state = 'succeeded', finished_at = now() WHERE id = ${run.id} AND state IN ('running','waiting')`);
    return;
  }
  await tx.execute(sql`UPDATE automation_run SET state = 'running' WHERE id = ${run.id} AND state = 'waiting'`);
  await enqueueJob(tx, "automation.node", { runId: run.id, nodeId: next.nodeId, iteration: next.iteration },
    { idempotencyKey: nodeJobKey(run.id, next.nodeId, next.iteration), queue: nodeQueue(plan, next.nodeId) });
}

async function checkpoint(tx: Tx, runId: Id, node: PlanNode, iteration: number, state: string, output: unknown, error: unknown = null): Promise<void> {
  await tx.execute(sql`
    INSERT INTO run_node (run_id, node_id, iteration, kind, state, output, error, finished_at)
    VALUES (${runId}, ${node.id}, ${iteration}, ${node.action.kind}, ${state},
            ${output === null || output === undefined ? null : JSON.stringify(output)}::jsonb,
            ${error === null ? null : JSON.stringify(error)}::jsonb,
            ${state === "waiting" ? null : sql`now()`})`);
}

/** Refusals whose reason is the node's code. */
const REASON_CODES = new Set(["adapter_unavailable", AI_EXTERNAL_SEND, AI_TARGET]);
const errorOf = (e: unknown): { code: string; message: string } =>
  isDomainError(e) ? { code: e.code === "validation" && REASON_CODES.has(e.details?.reason as string) ? e.details!.reason as string : e.code, message: e.message }
  : e instanceof ExprError ? { code: "expression", message: e.message }
  : { code: "error", message: "The step failed." };

/**
 * Both the node and the run name the record acted on (`recordId`), so a reader who can't read it sees the
 * code, not the message.
 */
export async function failNode(tx: Tx, run: RunRow, plan: Plan, node: PlanNode, iteration: number, err: { code: string; message: string }): Promise<void> {
  const recordId = await subjectIdOf(tx, run, plan, node.id, iteration);
  err = { ...err, message: withoutOutsideValues(node.action, err) };
  await checkpoint(tx, run.id, node, iteration, "failed", recordId ? { recordId } : null, err);
  await tx.execute(sql`
    UPDATE automation_run SET state = 'failed', finished_at = now(), error = ${JSON.stringify({ node: node.id, iteration, recordId, ...err })}::jsonb
    WHERE id = ${run.id}`);
  if (recordId) await tellMaker(tx, run, recordId, makeEffectId(run.id, node.id, iteration), err.message);
}

/** Once a day at most for one automation, and only if they can read the record it failed on. */
async function tellMaker(tx: Tx, run: RunRow, recordId: Id, effect: string, why: string): Promise<void> {
  const a = await one<{ name: string; maker: Id; service: Id; told: boolean }>(tx, sql`
    SELECT a.name, v.published_by AS maker, a.service_principal_id AS service,
           EXISTS (SELECT 1 FROM automation_run r WHERE r.automation_id = a.id AND r.id <> ${run.id} AND r.state = 'failed' AND r.finished_at > now() - interval '1 day') AS told
    FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = ${run.version} WHERE a.id = ${run.automation_id}`);
  const typeId = await typeOfRecord(tx, run.workspace_id, recordId);
  if (!a || a.told || !typeId) return;
  const defs = await loadTypeDefs(tx, typeId);
  const [rec] = await loadRecords(tx, defs, [recordId]);
  if (!rec || !(await notifiable(tx, defs, rec.row, a.maker)) || !wantsNotice(await notificationPrefsOf(tx, a.maker), "automation", "inbox")) return;
  const told = await rows(tx, sql`
    INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, message, actor_id, effect_id)
    SELECT ${newId()}, ${run.workspace_id}, ${a.maker}, ${recordId}, max(id), 'automation', ${`The automation “${a.name}” failed: ${why}`.slice(0, 1000)}, ${a.service}, ${effect}
    FROM record_event WHERE record_id = ${recordId} HAVING max(id) IS NOT NULL
    ON CONFLICT (recipient_id, effect_id) WHERE effect_id IS NOT NULL DO NOTHING RETURNING id`);
  if (told.length) await queuePush(tx, a.maker, recordId);
}

/**
 * A field's refusal quotes the value it was given, and run views never show outside values, so a step that
 * reads outside data keeps its message's words and loses its quotes. Expression errors quote only the
 * template: kept.
 */
const OUTSIDE = /\{\{\s*(trigger|step|item)\./;
function withoutOutsideValues(action: ActionT, err: { code: string; message: string }): string {
  // An ai_step's refusal may quote the model's words: outside data too.
  if (err.code === "expression" || FLOW.has(action.kind) || (action.kind !== "ai_step" && !OUTSIDE.test(JSON.stringify(action)))) return err.message;
  return err.message.replace(/"[^"]*"|“[^”]*”/g, "“…”");
}

async function subjectIdOf(tx: Tx, run: RunRow, plan: Plan, nodeId: string, iteration: number): Promise<Id | null> {
  const fe = enclosingForEach(plan, nodeId);
  if (!fe) return run.record_id;
  const set = (await forEachSets(tx, run.id)).get(fe.id);
  return set?.kind === "record" ? (set.items[iteration] as Id | undefined) ?? run.record_id : run.record_id;
}

type Subject = EffectContext["subject"];

async function subjectFor(tx: Tx, run: RunRow, plan: Plan, nodeId: string, iteration: number): Promise<Subject> {
  const fe = enclosingForEach(plan, nodeId);
  if (!fe) return { recordId: run.record_id, item: null };
  const set = (await forEachSets(tx, run.id)).get(fe.id);
  const x = set?.items[iteration];
  if (!set || x === undefined || x === null) throw new Error(`for_each ${fe.id} has no item ${iteration}`);
  if (set.kind === "payload") return { recordId: run.record_id, item: { kind: "payload", id: String(iteration), value: x as Record<string, unknown> } };
  return { recordId: run.record_id, item: { kind: set.kind, id: x as Id } };
}

/**
 * A response that wasn't kept offers nothing: reading it fails the step. An ai_step's answer is read the
 * same way.
 */
async function stepOutputs(tx: Tx, runId: Id): Promise<Record<string, Record<string, unknown>>> {
  const r = await rows<{ output: { as?: string; response?: Record<string, unknown> | null } }>(tx, sql`
    SELECT output FROM run_node WHERE run_id = ${runId} AND kind IN ('call_webhook', 'ai_step') AND state = 'succeeded' AND output ? 'as'`);
  const out: Record<string, Record<string, unknown>> = {};
  for (const n of r) if (n.output.as && n.output.response) out[`step.${n.output.as}`] = n.output.response;
  return out;
}

async function itemObject(tx: Tx, actor: Actor, item: NonNullable<Subject["item"]>, display: Map<string, Map<string, string>>): Promise<Record<string, unknown>> {
  if (item.kind === "payload") return item.value ?? {};
  if (item.kind === "record") {
    const r = await readRecordAs(tx, actor, item.id);
    display.set("item", r.display);
    return r.object;
  }
  return readRowAs(tx, actor, item.kind, item.id);
}

async function exprFor(tx: Tx, actor: Actor, run: RunRow, subject: Subject): Promise<(v: unknown, extra?: Record<string, Record<string, unknown>>) => Promise<unknown>> {
  let scope: ExprScope | null = null;
  const display = new Map<string, Map<string, string>>();
  const tz = (await one<{ timezone: string }>(tx, sql`SELECT timezone FROM workspace WHERE id = ${run.workspace_id}`))?.timezone ?? "Europe/London";
  return async (v, extra) => {
    if (typeof v !== "string" || !v.includes("{{")) return v;
    if (!scope) {
      // `{{trigger.subject}}`, a webhook body's top-level keys…
      const inbound = "inboundEventId" in run.event ? await triggerFieldsOf(tx, run.workspace_id, run.event.inboundEventId) : {};
      const objects: ExprScope["objects"] = { trigger: { ...inbound, kind: run.event.kind }, run: { id: run.id } };
      if (subject.recordId && v.includes("record.")) {
        const r = await readRecordAs(tx, actor, subject.recordId);
        objects.record = r.object;
        display.set("record", r.display);
      }
      if (subject.item && v.includes("item.")) objects.item = await itemObject(tx, actor, subject.item, display);
      if (v.includes("step.")) Object.assign(objects, await stepOutputs(tx, run.id));
      scope = { objects, display: (h, k) => display.get(h)?.get(k), today: todayIn(tz), now: new Date() };
    }
    // `record.` / `item.` may first appear in a later expression of the same node.
    if (subject.recordId && !scope.objects.record && v.includes("record.")) {
      const r = await readRecordAs(tx, actor, subject.recordId);
      scope.objects.record = r.object;
      display.set("record", r.display);
    }
    // A field map is stored as jsonb, whose key order isn't the author's, so `{{item.title}}` may come after a
    // `{{record.…}}` that built the scope.
    if (subject.item && !scope.objects.item && v.includes("item.")) scope.objects.item = await itemObject(tx, actor, subject.item, display);
    if (v.includes("step.") && !Object.keys(scope.objects).some((k) => k.startsWith("step."))) Object.assign(scope.objects, await stepOutputs(tx, run.id));
    return evaluate(v, extra ? { ...scope, objects: { ...scope.objects, ...extra } } : scope);
  };
}

export async function contextFor(tx: Tx, job: JobRow | undefined, run: RunRow, actor: Actor, plan: Plan, node: PlanNode, iteration: number): Promise<EffectContext> {
  const subject = await subjectFor(tx, run, plan, node.id, iteration);
  return {
    tx, actor, subject, expr: await exprFor(tx, actor, run, subject),
    effectId: makeEffectId(run.id, node.id, iteration), workspaceId: run.workspace_id, runId: run.id,
    principalId: actor.principal.id, configRevision: Number(run.config_revision), leaseToken: leaseToken(job),
  };
}

export async function serviceActorOf(tx: Tx, automationId: Id): Promise<Actor> {
  const a = await one<{ service_principal_id: Id }>(tx, sql`SELECT service_principal_id FROM automation WHERE id = ${automationId}`);
  return loadActor(tx, a!.service_principal_id, { channel: "automation" });
}

const FLOW = new Set(["branch", "for_each", "wait", "wait_for", "find_record"]);

type PhaseA =
  | { done: true }
  | { remote: { adapter: EffectAdapter; action: ActionT; nodeId: string; iteration: number; reconcile: string | null | false; automationId: Id } };

export async function runNodeJob(payload: Record<string, unknown>, job?: JobRow): Promise<void> {
  registerLocalAdapters();
  const runId = String(payload.runId);
  const nodeId = String(payload.nodeId);
  const iteration = Number(payload.iteration ?? 0);

  const a: PhaseA = await withCommandTx(async (tx): Promise<PhaseA> => {
    const run = await lockRun(tx, runId);
    if (!run || run.state !== "running") return { done: true };
    await holdLease(tx, job);
    if (await one(tx, sql`SELECT 1 FROM run_node WHERE run_id = ${runId} AND node_id = ${nodeId} AND iteration = ${iteration}`)) return { done: true };
    const plan = await loadPlan(tx, run.automation_id, run.version);
    const node = locate(plan, nodeId)?.node;
    if (!node) throw new Error(`node ${nodeId} is not in version ${run.version}`);
    const actor = await serviceActorOf(tx, run.automation_id);

    if (FLOW.has(node.action.kind)) {
      await runFlowNode(tx, run, plan, node, iteration, actor);
      return { done: true };
    }
    const adapter = adapterFor(node.action.kind);
    if (!adapter) {
      await failNode(tx, run, plan, node, iteration, { code: "adapter_unavailable", message: `No adapter runs "${node.action.kind}" in this install yet.` });
      return { done: true };
    }
    const effectIdV = makeEffectId(run.id, node.id, iteration);
    const guarantee = guaranteeOf(adapter, node.action);
    if (guarantee === "exactly_once") {
      const ctx = await contextFor(tx, job, run, actor, plan, node, iteration);
      let outcome: EffectOutcome;
      const aiWrite = await aiWriteOf(tx, run, plan, ctx.subject, node.action);
      try {
        outcome = await tx.transaction(async (sp) => {
          const out = await withAiWrite(aiWrite, () => adapter.execute({ ...ctx, tx: sp }, node.action as never));
          await engineFaults.afterEffect?.({ runId, nodeId, iteration, kind: node.action.kind });
          return out;
        });
      } catch (e) {
        if (!isDomainError(e) && !(e instanceof ExprError)) throw e; // infrastructure: the job retries
        await insertEffect(tx, run, node, iteration, guarantee, "failed", null, errorOf(e).message);
        await failNode(tx, run, plan, node, iteration, errorOf(e));
        return { done: true };
      }
      await insertEffect(tx, run, node, iteration, guarantee, outcome.state === "failed" ? "failed" : "succeeded", "output" in outcome ? outcome.output : null, null);
      if (outcome.state === "failed") {
        await failNode(tx, run, plan, node, iteration, { code: "failed", message: outcome.error });
        return { done: true };
      }
      await checkpoint(tx, run.id, node, iteration, "succeeded", "output" in outcome ? outcome.output ?? null : null);
      await advance(tx, run, after(plan, node.id, iteration, await counter(tx, run.id)), plan);
      return { done: true };
    }

    // Remote: what happened to an earlier attempt decides this one.
    const prior = await one<{ state: string; remote_ref: string | null; retention_until: unknown; output: unknown }>(tx, sql`
      SELECT state, remote_ref, retention_until, output FROM effect WHERE id = ${effectIdV} FOR UPDATE`);
    // AI text leaves only with the opt-in and an evaluated model. A refusal sends nothing and leaves no effect
    // in flight.
    if (!prior || prior.state === "pending") {
      const leave = await aiExternalSendRefusal(tx, run, plan, await subjectFor(tx, run, plan, node.id, iteration), node.action);
      if (leave) {
        if (prior) await tx.execute(sql`UPDATE effect SET state = 'failed', error = ${leave.message}, updated_at = now() WHERE id = ${effectIdV}`);
        await failNode(tx, run, plan, node, iteration, leave);
        return { done: true };
      }
    }
    if (!prior) {
      await insertEffect(tx, run, node, iteration, guarantee, "sending", null, null);
      return { remote: { adapter, action: node.action, nodeId, iteration, reconcile: false, automationId: run.automation_id } };
    }
    if (prior.state === "pending") {
      // An earlier attempt was definitely not sent (the adapter said retryable): send again.
      await tx.execute(sql`UPDATE effect SET state = 'sending', attempts = attempts + 1, updated_at = now() WHERE id = ${effectIdV}`);
      return { remote: { adapter, action: node.action, nodeId, iteration, reconcile: false, automationId: run.automation_id } };
    }
    if (prior.state !== "sending") {
      // Terminal without a checkpoint can't happen (both commit together); finish the node from it.
      await recordRemoteOutcome(tx, run, plan, node, iteration, prior.state === "failed"
        ? { state: "failed", error: "failed", retryable: false } : { state: prior.state as "succeeded", output: prior.output });
      return { done: true };
    }
    // The worker died between `sending` and the outcome.
    if (guarantee === "at_most_once_uncertain") {
      await tx.execute(sql`UPDATE effect SET state = 'uncertain', updated_at = now() WHERE id = ${effectIdV}`);
      await checkpoint(tx, run.id, node, iteration, "uncertain", { effectId: effectIdV, note: "may have been sent; not retried" });
      await advance(tx, run, after(plan, node.id, iteration, await counter(tx, run.id)), plan);
      return { done: true };
    }
    await tx.execute(sql`UPDATE effect SET attempts = attempts + 1, updated_at = now() WHERE id = ${effectIdV}`);
    if (guarantee === "at_least_once_reconcilable") {
      const horizon = prior.retention_until ? new Date(String(prior.retention_until)).getTime() - RETRY_MARGIN_MS : Number.POSITIVE_INFINITY;
      if (Date.now() > horizon) {
        await tx.execute(sql`UPDATE effect SET state = 'uncertain', updated_at = now() WHERE id = ${effectIdV}`);
        await checkpoint(tx, run.id, node, iteration, "uncertain", { effectId: effectIdV, note: "past the receiver's retention; reconcile by hand" });
        await advance(tx, run, after(plan, node.id, iteration, await counter(tx, run.id)), plan);
        return { done: true };
      }
      return { remote: { adapter, action: node.action, nodeId, iteration, reconcile: prior.remote_ref, automationId: run.automation_id } };
    }
    return { remote: { adapter, action: node.action, nodeId, iteration, reconcile: false, automationId: run.automation_id } };
  });
  if ("done" in a) return;

  const r = a.remote;
  let outcome: EffectOutcome;
  if (r.reconcile !== false && r.adapter.lookup) {
    // A lookup is by effect id; it reads nothing of the record, so it gets no transaction or expressions.
    const lookupCtx = await withCommandTx(async (tx) => {
      const run = (await one<RunRow>(tx, sql`SELECT * FROM automation_run WHERE id = ${runId}`))!;
      const actor = await serviceActorOf(tx, run.automation_id);
      return {
        actor, subject: { recordId: run.record_id, item: null }, expr: async (v: unknown) => v,
        effectId: makeEffectId(run.id, r.nodeId, r.iteration), workspaceId: run.workspace_id, runId: run.id,
        principalId: actor.principal.id, configRevision: Number(run.config_revision), leaseToken: leaseToken(job),
      };
    });
    const state = await r.adapter.lookup(lookupCtx, r.reconcile);
    if (state === "succeeded") outcome = { state: "succeeded", remoteRef: r.reconcile ?? undefined };
    else if (state === "failed") outcome = { state: "failed", error: "The receiver reports the operation failed.", retryable: false };
    else if (state === "in_progress") throw new Error("remote operation still in progress; retry later");
    else if (state === "expired") outcome = { state: "uncertain", reason: "The receiver no longer remembers this operation." };
    else outcome = await callRemote(runId, r, job); // unknown, within retention: never happened, so send again
  } else {
    outcome = await callRemote(runId, r, job);
  }
  await engineFaults.afterRemote?.({ runId, nodeId: r.nodeId, iteration: r.iteration, kind: r.action.kind });
  if (outcome.state === "failed" && outcome.retryable) {
    // At most once: the adapter says nothing went out, so the retry may send.
    if (guaranteeOf(r.adapter, r.action) === "at_most_once_uncertain") {
      await withCommandTx((tx) => tx.execute(sql`
        UPDATE effect SET state = 'pending', error = ${outcome.error}, updated_at = now()
        WHERE id = ${makeEffectId(runId, r.nodeId, r.iteration)} AND state = 'sending'`));
    }
    throw new Error(`retryable: ${outcome.error}`);
  }
  await withCommandTx(async (tx) => {
    const run = await lockRun(tx, runId);
    if (!run || run.state !== "running") return;
    await holdLease(tx, job);
    if (await one(tx, sql`SELECT 1 FROM run_node WHERE run_id = ${runId} AND node_id = ${r.nodeId} AND iteration = ${r.iteration}`)) return;
    const plan = await loadPlan(tx, run.automation_id, run.version);
    const node = locate(plan, r.nodeId)!.node;
    let final = outcome;
    // An adapter's local writes commit with the outcome, once.
    if (r.adapter.commit && outcome.state === "succeeded") {
      const ctx = await contextFor(tx, job, run, await serviceActorOf(tx, run.automation_id), plan, node, r.iteration);
      try {
        final = await tx.transaction((sp) => r.adapter.commit!({ ...ctx, tx: sp }, r.action as never, outcome));
      } catch (e) {
        if (!isDomainError(e) && !(e instanceof ExprError)) throw e;
        final = { state: "failed", error: errorOf(e).message, retryable: false, code: errorOf(e).code };
      }
    }
    await recordRemoteOutcome(tx, run, plan, node, r.iteration, final);
  });
}

/** Lookups may re-send only within the receiver's retention minus this margin. */
export const RETRY_MARGIN_MS = 2 * 86_400_000;

/** A remote call's `ctx.tx`: the call runs outside any engine transaction, so touching it is a bug. */
const NO_TX = new Proxy({}, {
  get(_t, p) {
    if (p === "then" || typeof p === "symbol") return undefined; // not a thenable; safe to inspect
    throw new Error("a remote effect adapter runs outside the engine's transaction: open your own short one");
  },
}) as Tx;

/**
 * ONE short read-only snapshot for `tx` and `expr`, so a send's recipients, addresses and rendering agree.
 * It closes before the adapter talks to the network.
 */
export async function readRemoteContext<T>(ctx: EffectContext, fn: (c: EffectContext) => Promise<T>): Promise<T> {
  return withReadSnapshot(async (tx) => {
    const run = await one<RunRow>(tx, sql`SELECT * FROM automation_run WHERE id = ${ctx.runId}`);
    if (!run) throw new Error(`run ${ctx.runId} is gone`);
    return fn({ ...ctx, tx, expr: await exprFor(tx, ctx.actor, run, ctx.subject) });
  });
}

async function callRemote(runId: Id, r: Extract<PhaseA, { remote: unknown }>["remote"], job: JobRow | undefined): Promise<EffectOutcome> {
  // The context is read in one short transaction; the call holds none (a render is up to 30 s).
  const { run, actor, subject } = await withCommandTx(async (tx) => {
    const run = (await one<RunRow>(tx, sql`SELECT * FROM automation_run WHERE id = ${runId}`))!;
    const plan = await loadPlan(tx, run.automation_id, run.version);
    const actor = await serviceActorOf(tx, run.automation_id);
    return { run, actor, subject: await subjectFor(tx, run, plan, r.nodeId, r.iteration) };
  });
  const ctx: EffectContext = {
    tx: NO_TX, actor, subject,
    // Each expression reads in its own snapshot, as the service principal sees the subject then.
    expr: (v, extra) => withReadSnapshot(async (tx) => (await exprFor(tx, actor, run, subject))(v, extra)),
    effectId: makeEffectId(run.id, r.nodeId, r.iteration), workspaceId: run.workspace_id, runId: run.id,
    principalId: actor.principal.id, configRevision: Number(run.config_revision), leaseToken: leaseToken(job),
  };
  try {
    return await r.adapter.execute(ctx, r.action as never);
  } catch (e) {
    if (isDomainError(e) || e instanceof ExprError) return { state: "failed", error: errorOf(e).message, retryable: false, code: errorOf(e).code };
    throw e;
  }
}

async function recordRemoteOutcome(tx: Tx, run: RunRow, plan: Plan, node: PlanNode, iteration: number, outcome: EffectOutcome): Promise<void> {
  const id = makeEffectId(run.id, node.id, iteration);
  await tx.execute(sql`
    UPDATE effect SET state = ${outcome.state}, updated_at = now(),
      remote_ref = COALESCE(${"remoteRef" in outcome ? outcome.remoteRef ?? null : null}, remote_ref),
      output = ${"output" in outcome && outcome.output !== undefined ? JSON.stringify(outcome.output) : null}::jsonb,
      error = ${outcome.state === "failed" ? outcome.error : outcome.state === "uncertain" ? outcome.reason : null}
    WHERE id = ${id}`);
  if (outcome.state === "failed") return failNode(tx, run, plan, node, iteration, { code: outcome.code ?? "failed", message: outcome.error });
  await checkpoint(tx, run.id, node, iteration, outcome.state === "uncertain" ? "uncertain" : "succeeded", "output" in outcome ? outcome.output ?? null : { effectId: id });
  await advance(tx, run, after(plan, node.id, iteration, await counter(tx, run.id)), plan);
}

/**
 * Null when no value reads AI text. The write hook marks these keys, and refuses an address, a person, a
 * link or a title.
 */
async function aiWriteOf(tx: Tx, run: RunRow, plan: Plan, subject: Subject, action: ActionT): Promise<AiWrite | null> {
  const at = { tx, workspaceId: run.workspace_id, runId: run.id, plan, subject };
  if (action.kind === "create_checklist") {
    const read = await aiTextReads(at, Object.fromEntries(action.items.map((v, i) => [String(i), v])));
    const first = read.values().next();
    return first.done ? null : { keys: new Map([["title", first.value]]), automationId: run.automation_id, runId: run.id };
  }
  const texts = action.kind === "set_field" ? { [action.field]: action.value }
    : action.kind === "create_record" || action.kind === "create_linked_record" ? action.fields
    : action.kind === "create_from_rows" ? action.mapping
    : action.kind === "duplicate" ? await copiedValues(tx, run.workspace_id, subject)
    : null;
  if (!texts) return null;
  const keys = await aiTextReads(at, texts);
  return keys.size ? { keys, automationId: run.automation_id, runId: run.id } : null;
}

/** What a `duplicate` copies, so a marked value's copy is marked. */
async function copiedValues(tx: Tx, workspaceId: Id, subject: Subject): Promise<Record<string, string> | null> {
  const [head, recordId] = subject.item?.kind === "record" ? ["item", subject.item.id] : ["record", subject.recordId];
  const typeId = recordId ? await typeOfRecord(tx, workspaceId, recordId) : null;
  if (!typeId) return null;
  const defs = await loadTypeDefs(tx, typeId);
  return Object.fromEntries(defs.fields.filter((f) => !isComputed(f)).map((f) => [f.key, `{{${head}.${f.key}}}`]));
}

/** An adapter may declare its guarantee per action (IO's notify: in-app exactly once, email at most once). */
function guaranteeOf(adapter: EffectAdapter, action: ActionT): EffectGuarantee {
  return adapter.guaranteeFor?.(action) ?? adapter.guarantee;
}

async function insertEffect(tx: Tx, run: RunRow, node: PlanNode, iteration: number, guarantee: EffectGuarantee, state: string, output: unknown, error: string | null): Promise<void> {
  await tx.execute(sql`
    INSERT INTO effect (id, workspace_id, run_id, node_id, iteration, action_kind, guarantee, state, output, error)
    VALUES (${makeEffectId(run.id, node.id, iteration)}, ${run.workspace_id}, ${run.id}, ${node.id}, ${iteration}, ${node.action.kind},
            ${guarantee}, ${state}, ${output === null || output === undefined ? null : JSON.stringify(output)}::jsonb, ${error})`);
}

async function recordDefs(tx: Tx, run: RunRow): Promise<ObjectTypeDef | null> {
  if (!run.record_id) return null;
  const t = await typeOfRecord(tx, run.workspace_id, run.record_id);
  return t ? loadTypeDefs(tx, t) : null;
}

/** `actor_is` decides from the event's actor; every other leaf is false. Dispatch and branch both use it. */
export function constantTruth(c: Condition, actorKind: string | null): boolean {
  if ("all" in c) return c.all.every((x) => constantTruth(x, actorKind));
  if ("any" in c) return c.any.some((x) => constantTruth(x, actorKind));
  if ("not" in c) return !constantTruth(c.not, actorKind);
  if ("event" in c && c.event === "actor_is") return !!actorKind && (c.kinds as string[]).includes(actorKind);
  return false;
}

async function runActorKind(tx: Tx, run: RunRow): Promise<string | null> {
  const d = await one<{ actor_kind: string }>(tx, sql`
    SELECT actor_kind FROM automation_dispatch WHERE automation_id = ${run.automation_id} AND source_event_id = ${run.source_event_id}`);
  return d?.actor_kind ?? null;
}

async function runFlowNode(tx: Tx, run: RunRow, plan: Plan, node: PlanNode, iteration: number, actor: Actor): Promise<void> {
  const a = node.action;
  const count = await counter(tx, run.id);
  try {
    switch (a.kind) {
      case "branch": {
        const defs = await recordDefs(tx, run);
        const actorKind = await runActorKind(tx, run);
        const facts = await eventFacts(tx, run.event, defs, actorKind ?? "");
        const holds = defs && run.record_id
          ? await conditionHolds(tx, actor, defs, run.record_id, a.if as Condition, facts)
          : constantTruth(defs ? resolveEventLeaves(a.if as Condition, defs, facts) : (a.if as Condition), actorKind);
        await checkpoint(tx, run.id, node, iteration, "succeeded", { path: holds ? "then" : "else" });
        return advance(tx, run, enter(plan, node, holds ? "then" : "else", count), plan);
      }
      case "for_each": {
        const set = await snapshotSet(tx, run, actor, a);
        if (set.kind === "payload" && !(await takeItemBudget(tx, run.automation_id, set.items.length))) {
          return failNode(tx, run, plan, node, iteration, { code: "rate_limited", message: `This automation has gone through its ${ITEM_BUDGET.items.toLocaleString("en-GB")} event-list items for this minute.` });
        }
        await checkpoint(tx, run.id, node, iteration, "succeeded", set);
        const n = set.items.length;
        return advance(tx, run, enter(plan, node, "do", (id) => (id === node.id ? n : count(id))), plan);
      }
      case "wait": {
        const resumeAt = await resumeAtOf(tx, run, actor, a);
        const waitId = newId();
        await tx.execute(sql`
          INSERT INTO run_wait (id, workspace_id, run_id, node_id, iteration, kind, resume_at)
          VALUES (${waitId}, ${run.workspace_id}, ${run.id}, ${node.id}, ${iteration}, 'wait', ${resumeAt.toISOString()}::timestamptz)`);
        await checkpoint(tx, run.id, node, iteration, "waiting", { until: resumeAt.toISOString() });
        await tx.execute(sql`UPDATE automation_run SET state = 'waiting' WHERE id = ${run.id}`);
        await enqueueJob(tx, "automation.wait_due", { waitId }, { idempotencyKey: waitDueKey(waitId), runAt: resumeAt });
        return;
      }
      case "find_record": {
        // The record the event is about becomes the run's. An older version with an email lookup fails here,
        // having looked nothing up.
        if (run.event.kind === "email.received") return failNode(tx, run, plan, node, iteration, { code: "refused", message: EMAIL_LOOKUP_REFUSED });
        const { found, value } = await findSubject(tx, run, actor, a);
        if (found === "rate_limited") {
          return failNode(tx, run, plan, node, iteration, { code: "rate_limited", message: "That record has had too many runs of this automation in the last minute." });
        }
        if (!found && a.orCreate && value !== null) {
          const made = await createSubject(tx, run, actor, a, a.orCreate, value);
          await tx.execute(sql`UPDATE automation_run SET record_id = ${made.id} WHERE id = ${run.id}`);
          await checkpoint(tx, run.id, node, iteration, "succeeded", made.created ? { found: false, createdRecordId: made.id } : { found: true, recordId: made.id });
          return advance(tx, run, after(plan, node.id, iteration, count), plan);
        }
        if (!found) {
          // Not found, or no value: the run ends here. Identical whether or not such a record exists on a board the
          // automation can't read (no hint in the output, state or timing path).
          await checkpoint(tx, run.id, node, iteration, "succeeded", { found: false });
          return advance(tx, run, END, plan);
        }
        await tx.execute(sql`UPDATE automation_run SET record_id = ${found} WHERE id = ${run.id}`);
        await checkpoint(tx, run.id, node, iteration, "succeeded", { found: true, recordId: found });
        return advance(tx, run, after(plan, node.id, iteration, count), plan);
      }
      case "wait_for": {
        const { correlation, recordWait } = await correlationOf(tx, run, a.event);
        if (recordWait) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`wait:${correlation}`}, 0))`);
        const timeoutAt = afterDuration(a.timeout);
        const waitId = newId();
        await tx.execute(sql`
          INSERT INTO run_wait (id, workspace_id, run_id, node_id, iteration, kind, event_type, correlation, lower_bound, timeout_at)
          SELECT ${waitId}, ${run.workspace_id}, ${run.id}, ${node.id}, ${iteration}, 'wait_for', ${a.event}, ${correlation},
                 ${recordWait ? sql`pg_current_snapshot()` : sql`r.start_snapshot`}, ${timeoutAt.toISOString()}::timestamptz
          FROM automation_run r WHERE r.id = ${run.id}`);
        await checkpoint(tx, run.id, node, iteration, "waiting", { event: a.event, until: timeoutAt.toISOString() });
        await tx.execute(sql`UPDATE automation_run SET state = 'waiting' WHERE id = ${run.id}`);
        // Both orders: the wait's own match job sees any event already committed.
        await enqueueJob(tx, "automation.match", { correlation }, { idempotencyKey: `automation.match:wait:${waitId}` });
        await enqueueJob(tx, "automation.wait_timeout", { waitId }, { idempotencyKey: waitTimeoutKey(waitId), runAt: timeoutAt });
        return;
      }
    }
  } catch (e) {
    if (!isDomainError(e) && !(e instanceof ExprError)) throw e;
    await failNode(tx, run, plan, node, iteration, errorOf(e));
  }
}

/** Per automation, per minute, across all its runs. Mutable for tests. */
export const ITEM_BUDGET = { items: 2_000 };

/**
 * All `n` or nothing (false). One row per automation, locked by the upsert in the for_each's own
 * transaction, so concurrent runs serialise and a rollback gives the items back.
 */
async function takeItemBudget(tx: Tx, automationId: Id, n: number): Promise<boolean> {
  if (n === 0) return true;
  if (n > ITEM_BUDGET.items) return false;
  const r = await one<{ used: number }>(tx, sql`
    INSERT INTO automation_item_budget AS b (automation_id, window_start, used)
    VALUES (${automationId}, date_trunc('minute', now()), ${n})
    ON CONFLICT (automation_id) DO UPDATE SET
      used = CASE WHEN b.window_start = EXCLUDED.window_start THEN b.used + EXCLUDED.used ELSE EXCLUDED.used END,
      window_start = EXCLUDED.window_start
    WHERE b.window_start <> EXCLUDED.window_start OR b.used + EXCLUDED.used <= ${ITEM_BUDGET.items}
    RETURNING used`);
  return !!r;
}

async function snapshotSet(tx: Tx, run: RunRow, actor: Actor, a: Extract<ActionT, { kind: "for_each" }>): Promise<ForEachSet> {
  const cap = a.cap ?? FOR_EACH_CAP;
  const tooMany = (n: number) => new DomainError("validation", `That's ${n} items; this step's limit is ${cap}.`, { reason: "for_each_cap" });
  const over = a.over;
  if ("trigger" in over) {
    // Snapshotted whole into this checkpoint; the cap and the size bound apply before anything runs.
    const p = "inboundEventId" in run.event ? await inboundPayloadOf(tx, run.workspace_id, run.event.inboundEventId) : null;
    if (!p) throw new DomainError("validation", "The event this run started from is no longer kept.", { reason: "event_expired" });
    const got = payloadItems(p, over.trigger);
    if (!got.ok) throw new DomainError("validation", got.message, { reason: "payload_path" });
    if (got.items.length > cap) throw tooMany(got.items.length);
    if (snapshotTooLarge(got.items)) throw new DomainError("validation", "The event's list is too large to go through.", { reason: "payload_too_large" });
    return { kind: "payload", items: got.items };
  }
  if (!run.record_id) throw new DomainError("validation", "for_each needs a trigger record.");
  if ("link" in over) {
    const view = await getRecord(tx, actor, run.record_id);
    const refs = view.links[over.link];
    if (!refs) throw new DomainError("validation", `"${over.link}" isn't a link field of this record.`);
    const defs = (await recordDefs(tx, run))!;
    const f = defs.fields.find((x) => x.key === over.link)!;
    const target = await loadTypeDefs(tx, f.options.targetObjectTypeId!);
    const ids = await filterRecords(tx, actor, target, refs.map((x) => x.id), a.where as Condition | undefined);
    if (ids.length > cap) throw tooMany(ids.length);
    return { kind: "record", items: ids };
  }
  await readRecordAs(tx, actor, run.record_id);
  const all = await systemRows(tx, over.rows, { recordId: run.record_id });
  const ids = all.filter((r) => rowMatches(a.where as Condition | undefined, r)).map((r) => r.id as Id);
  if (ids.length > cap) throw tooMany(ids.length);
  return { kind: over.rows, items: ids };
}

/**
 * The one record on the automation's SCOPE boards and readable by its service principal, found through
 * listRecords. No value finds nothing: an empty field never matches. Zero or several: null.
 */
async function findSubject(tx: Tx, run: RunRow, actor: Actor, a: Extract<ActionT, { kind: "find_record" }>): Promise<{ found: Id | null | "rate_limited"; value: string | number | null }> {
  let v: unknown;
  try {
    v = await (await exprFor(tx, actor, run, { recordId: null, item: null }))(a.equals);
  } catch (e) {
    if (e instanceof ExprError) return { found: null, value: null }; // the event doesn't carry that key: nothing to look for
    throw e;
  }
  const at = await one<{ object_type_id: Id }>(tx, sql`SELECT object_type_id FROM automation WHERE id = ${run.automation_id}`);
  const defs = await loadTypeDefs(tx, at!.object_type_id);
  const f = defs.fields.find((x) => x.key === a.field && !x.archivedAt);
  if (!f) throw new DomainError("validation", `"${a.field}" is no longer a field of ${defs.name}.`);
  const value = lookupValue(v, f.type === "number");
  if (value === null) return { found: null, value };
  const scope = await loadAccessScope(tx, actor);
  const boards = (await rows<{ board_id: Id }>(tx, sql`
    SELECT board_id FROM automation_grant WHERE automation_id = ${run.automation_id} AND scope ORDER BY board_id`))
    .map((b) => b.board_id).filter((b) => scope.grants.has(b) && scope.boards.get(b)?.objectTypeId === defs.id);
  if (!boards.length) return { found: null, value };
  const found = await listRecords(tx, actor, { boardIds: boards, filter: { op: "eq", left: { field: f.key }, right: value }, limit: 2 });
  if (found.rows.length !== 1) return { found: null, value };
  const id = found.rows[0]!.id;
  // A flood of outside events naming one record can't drive it past the per-record rate limit.
  const { RUN_RATE_LIMIT } = await import("./dispatch");
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`automation.dispatch:${run.automation_id}:${id}`}, 0))`);
  const recent = await one<{ n: number }>(tx, sql`
    SELECT count(*)::int AS n FROM automation_run
    WHERE automation_id = ${run.automation_id} AND record_id = ${id} AND id <> ${run.id}
      AND started_at > now() - make_interval(secs => ${RUN_RATE_LIMIT.windowMs / 1000})`);
  if ((recent?.n ?? 0) >= RUN_RATE_LIMIT.runs) return { found: "rate_limited", value };
  return { found: id, value };
}

/**
 * As the automation's service principal. Where another run made it a moment ago, the unique field says so
 * and it is that one.
 */
async function createSubject(tx: Tx, run: RunRow, actor: Actor, a: Extract<ActionT, { kind: "find_record" }>, make: { board: Id; fields: Record<string, string> }, value: string | number): Promise<{ id: Id; created: boolean }> {
  const expr = await exprFor(tx, actor, run, { recordId: null, item: null });
  const values: Record<string, unknown> = {};
  for (const [k, e] of Object.entries(make.fields)) values[k] = await expr(e);
  const { title, ...rest } = values;
  const id = await unlessTaken(tx, a.field, async (sp) =>
    (await createRecord({ tx: sp, actor, cause: "automation", causeRef: `run:${run.id}` }, {
      board: make.board, title: title === null || title === undefined || title === "" ? String(value) : String(title), values: { ...rest, [a.field]: value },
    })).id);
  if (id) return { id, created: true };
  const { found } = await findSubject(tx, run, actor, a);
  if (!found || found === "rate_limited") throw new DomainError("unique_violation", "A record that is archived, or on a board this automation can't read, already holds that value.");
  return { id: found, created: false };
}

type Duration = { amount: number; unit: "minutes" | "hours" | "days" | "business_hours" | "business_days" };

function afterDuration(d: Duration): Date {
  if (d.unit === "business_days") return addBusinessDays(new Date(), d.amount);
  if (d.unit === "business_hours") throw new DomainError("validation", "Business hours need a business calendar.", { reason: "calendar_required" });
  return new Date(Date.now() + d.amount * { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }[d.unit]);
}

async function resumeAtOf(tx: Tx, run: RunRow, actor: Actor, a: Extract<ActionT, { kind: "wait" }>): Promise<Date> {
  if (a.for) return afterDuration(a.for);
  const expr = await exprFor(tx, actor, run, { recordId: run.record_id, item: null });
  const v = await expr(a.until);
  if (typeof v !== "string" || !v) throw new DomainError("validation", "`wait until` needs a date.");
  if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
    // Midnight at the start of that day in the workspace's timezone.
    const r = await one<{ at: string }>(tx, sql`
      SELECT ((${v}::date)::timestamp AT TIME ZONE w.timezone)::text AS at FROM workspace w WHERE w.id = ${run.workspace_id}`);
    return new Date(String(r!.at));
  }
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) throw new DomainError("validation", "`wait until` needs a date.");
  return d;
}

/**
 * Record events correlate on the trigger record, with the wait's own snapshot as the lower bound. Every
 * other event correlates on what THIS run created, never a bare record id, with the run's start as the
 * lower bound.
 */
/** wait_for event to the actions whose effect it answers. */
const PRODUCERS: Record<string, string[]> = {
  "approval.resolved": ["request_approval"],
  "suite.event": ["create_signature_document", "send_form"],
  "webhook.received": ["call_webhook"],
  "email.received": ["send_email"],
};

async function correlationOf(tx: Tx, run: RunRow, event: string): Promise<{ correlation: string; recordWait: boolean }> {
  if (event === "record.updated" || event === "record.stage_changed") {
    if (!run.record_id) throw new DomainError("validation", "Waiting for a record change needs a trigger record.");
    return { correlation: `record:${run.record_id}`, recordWait: true };
  }
  // The latest effect that PRODUCES this event, never "whatever was correlated last".
  const kinds = PRODUCERS[event] ?? [];
  const e = await one<{ id: string; state: string; c: string | null }>(tx, sql`
    SELECT id, state, output->>'correlation' AS c FROM effect
    WHERE run_id = ${run.id} AND (output ? 'correlation' OR (action_kind = 'send_email' AND state = 'uncertain')) AND action_kind = ANY(ARRAY[${sql.join([...kinds, ""].map((k) => sql`${k}`), sql`, `)}]::text[])
    ORDER BY created_at DESC, id DESC LIMIT 1`);
  // SMTP may have accepted the last send before its output was saved. Its Message-ID is stable.
  if (event === "email.received" && e?.state === "uncertain") return { correlation: `email:${messageIdFor(e.id)}`, recordWait: false };
  if (!e?.c) throw new DomainError("validation", `Nothing earlier in this automation can be waited for with "${event}".`);
  return { correlation: e.c, recordWait: false };
}
