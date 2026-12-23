import { sql } from "drizzle-orm";
import { NEVER_LIVE } from "@/lib/automations/view/visible";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { isDomainError } from "@/lib/core/errors";
import type { Condition } from "@/lib/core/query/ast";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, withCommandTx, type Tx } from "@/lib/db/tx";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import type { TriggerEmission, TriggerEvent, TriggerT } from "../contract";
import { conditionHolds, eventFacts, type EventFacts } from "./conditions";
import { needsRecord } from "../record-steps";
import { INTERPRETER_VERSION, type Plan, type PlanNode } from "./plan";
import { constantTruth, nodeQueue } from "./run";
import { nodeJobKey } from "./keys";
import { onlyHolds } from "./payload";
import { triggerFieldsOf } from "@/lib/inbound/events";

/**
 * Runs INSIDE the emitting command's transaction. The dispatch row records the automation's CURRENT
 * version and is unique per source event, so a redelivered event never gets a second run, even after a
 * later publish. The job then decides, as the service principal and on the pinned version.
 * Loop protection: an event caused by a run carries its causal root at depth + 1; past MAX_CAUSAL_DEPTH
 * the dispatch is recorded `loop_capped` and nothing runs.
 */
export const MAX_CAUSAL_DEPTH = 5;
/** Per automation, per record. Enforced in the database, so it holds across processes. */
export const RUN_RATE_LIMIT = { runs: 20, windowMs: 60_000 };
/**
 * Per causal root. The depth cap bounds how LONG a chain is, not how WIDE: an automation creating k
 * records per run reaches k^5 runs, each on a fresh record. Above the for_each cap, so one human change
 * fanning out to 500 linked records still runs.
 */
export const CASCADE_LIMIT = { runs: 1_000 };

interface Candidate { id: Id; version: number; trigger: TriggerT }

const boardOf = (e: TriggerEvent): Id | null => ("boardId" in e ? e.boardId : null);
const recordOf = (e: TriggerEvent): Id | null =>
  e.kind === "manual" ? e.recordIds[0] ?? null : "recordId" in e && typeof e.recordId === "string" ? e.recordId : null;

const live = sql`NOT ${NEVER_LIVE}`;

async function candidates(tx: Tx, e: TriggerEvent): Promise<Candidate[]> {
  const board = boardOf(e);
  if ("automationId" in e) {
    return rows<Candidate>(tx, sql`
      SELECT a.id, a.current_version AS version, v.definition->'trigger' AS trigger
      FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
      ${board ? sql`JOIN automation_grant g ON g.automation_id = a.id AND g.board_id = ${board} AND g.scope` : sql``}
      WHERE a.id = ${e.automationId} AND a.workspace_id = ${e.workspaceId} AND a.archived_at IS NULL AND a.trigger_kind = ${e.kind} AND ${live}`);
  }
  return rows<Candidate>(tx, sql`
    SELECT a.id, a.current_version AS version, v.definition->'trigger' AS trigger
    FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    ${board ? sql`JOIN automation_grant g ON g.automation_id = a.id AND g.board_id = ${board} AND g.scope` : sql``}
    WHERE a.workspace_id = ${e.workspaceId} AND a.archived_at IS NULL AND a.trigger_kind = ${e.kind} AND ${live}
    ORDER BY a.id`);
}

/** An event a run caused continues that run's chain. */
export async function causalOf(tx: Tx, cause: string | undefined, causeRef: string | null | undefined, sourceEventId: string): Promise<{ root: string; depth: number }> {
  if (cause === "automation" && causeRef?.startsWith("run:")) {
    const r = await one<{ causal_root: string; depth: number }>(tx, sql`SELECT causal_root, depth FROM automation_run WHERE id = ${causeRef.slice(4)}::uuid`);
    if (r) return { root: r.causal_root, depth: r.depth + 1 };
  }
  return { root: sourceEventId, depth: 0 };
}

/** `prefilter` is an optimisation only: the dispatch job re-checks every filter from the stored event. */
export async function dispatchEmission(tx: Tx, emission: TriggerEmission, prefilter?: (t: TriggerT) => boolean): Promise<number> {
  const e = emission.event;
  let offered = 0;
  for (const c of await candidates(tx, e)) {
    if (prefilter && !prefilter(c.trigger)) continue;
    const capped = emission.depth > MAX_CAUSAL_DEPTH;
    const ins = await rows<{ automation_id: Id }>(tx, sql`
      INSERT INTO automation_dispatch (automation_id, source_event_id, workspace_id, version, event, record_id, causal_root, depth,
                                       actor_kind, outcome, decided_at)
      VALUES (${c.id}, ${e.sourceEventId}, ${e.workspaceId}, ${c.version}, ${JSON.stringify(e)}::jsonb, ${recordOf(e)},
              ${emission.causalRootId ?? e.sourceEventId}, ${emission.depth}, ${emission.actorKind},
              ${capped ? "loop_capped" : "pending"}, ${capped ? sql`now()` : null})
      ON CONFLICT (automation_id, source_event_id) DO NOTHING RETURNING automation_id`);
    if (!ins.length || capped) continue;
    await enqueueJob(tx, "automation.dispatch", { automationId: c.id, sourceEventId: e.sourceEventId },
      { idempotencyKey: `automation.dispatch:${c.id}:${e.sourceEventId}` });
    offered++;
  }
  return offered;
}

interface DispatchRow {
  automation_id: Id; source_event_id: string; workspace_id: Id; version: number; event: TriggerEvent; record_id: Id | null;
  causal_root: string; depth: number; actor_kind: string; outcome: string;
}

/** The automation's service principal as it is NOW (deactivation and revoked grants count). */
export async function serviceActor(tx: Tx, automationId: Id): Promise<Actor> {
  const a = await one<{ service_principal_id: Id }>(tx, sql`SELECT service_principal_id FROM automation WHERE id = ${automationId}`);
  return loadActor(tx, a!.service_principal_id, { channel: "automation" });
}

async function triggerPasses(tx: Tx, actor: Actor, automationId: Id, matchVersion: number, trigger: TriggerT, e: TriggerEvent, defs: ObjectTypeDef | null, facts: EventFacts): Promise<boolean> {
  switch (trigger.kind) {
    case "record.updated":
      return !trigger.fields?.length || trigger.fields.some((k) => facts.changedKeys.has(k));
    case "record.derived_changed":
      return trigger.fields.some((k) => facts.changedKeys.has(k));
    case "record.stage_changed": {
      if (!defs) return false;
      return facts.stageChanges.some((s) => (!trigger.field || s.field === trigger.field) && (!trigger.from || s.from === trigger.from) && (!trigger.to || s.to === trigger.to));
    }
    case "record.field_matches": {
      const recordId = recordOf(e);
      if (!defs || !recordId) return false;
      const now = await conditionHolds(tx, actor, defs, recordId, trigger.where as Condition, facts);
      const prev = await one<{ matched: boolean }>(tx, sql`
        SELECT matched FROM automation_match_state WHERE automation_id = ${automationId} AND record_id = ${recordId} AND match_version = ${matchVersion} FOR UPDATE`);
      await tx.execute(sql`
        INSERT INTO automation_match_state (automation_id, record_id, match_version, matched) VALUES (${automationId}, ${recordId}, ${matchVersion}, ${now})
        ON CONFLICT (automation_id, record_id, match_version) DO UPDATE SET matched = EXCLUDED.matched`);
      return now && !prev?.matched;
    }
    // The trigger's own filter, never "any policy" / "any rule".
    case "sla.warning": case "sla.breached":
      return !trigger.policy || (e.kind === trigger.kind && e.policyId === trigger.policy);
    case "recurrence.due":
      return !trigger.rule || (e.kind === "recurrence.due" && e.ruleId === trigger.rule);
    case "date.reached": case "record.idle":
      // A sweep names the automation whose watch it is; an event without one is no watch's.
      return "automationId" in e && e.automationId === automationId;
    case "form.submitted":
      // Only the form the automation names (or, naming none, any form on its boards).
      return e.kind === "form.submitted" && (!trigger.form || trigger.form === e.formId);
    case "approval.resolved":
      return e.kind === "approval.resolved" && (trigger.outcome === "any" || trigger.outcome === e.outcome);
    case "webhook.received":
    case "email.received": {
      // Only the endpoint / mailbox the automation names (the event's channel).
      if (!("inboundEventId" in e)) return false;
      const ch = await one<{ channel: string }>(tx, sql`
        SELECT channel FROM inbound_event WHERE id = ${e.inboundEventId} AND workspace_id = ${e.workspaceId}
          AND source = ${trigger.kind === "webhook.received" ? "webhook" : "email"}`);
      return ch?.channel === (trigger.kind === "webhook.received" ? trigger.endpoint : trigger.mailbox);
    }
    case "suite.event": {
      // Only the source and event the automation names, never every suite event.
      if (!("inboundEventId" in e)) return false;
      const ch = await one<{ channel: string }>(tx, sql`
        SELECT channel FROM inbound_event WHERE id = ${e.inboundEventId} AND workspace_id = ${e.workspaceId} AND source = 'suite'`);
      if (ch?.channel !== `${trigger.source}.${trigger.event}`) return false;
      // An event past its retention offers no keys, so it starts nothing.
      return !trigger.only || onlyHolds(trigger.only, await triggerFieldsOf(tx, e.workspaceId, e.inboundEventId));
    }
    default:
      return true;
  }
}

function needsSource(n: PlanNode): boolean {
  return needsRecord(n.action) || n.action.kind === "ai_step"
    || !!(n.then?.some(needsSource) || n.else?.some(needsSource) || n.do?.some(needsSource) || n.onTimeout?.some(needsSource));
}

export async function runDispatchJob(payload: Record<string, unknown>): Promise<void> {
  const automationId = String(payload.automationId);
  const sourceEventId = String(payload.sourceEventId);
  await withCommandTx(async (tx) => {
    const d = await one<DispatchRow>(tx, sql`
      SELECT * FROM automation_dispatch WHERE automation_id = ${automationId} AND source_event_id = ${sourceEventId} FOR UPDATE`);
    if (!d || d.outcome !== "pending") return;
    // One decision at a time per (automation, record): the rate limit's count and field_matches' last state
    // are read-then-write.
    if (d.record_id) await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`automation.dispatch:${automationId}:${d.record_id}`}, 0))`);
    const decide = (outcome: string) => tx.execute(sql`
      UPDATE automation_dispatch SET outcome = ${outcome}, decided_at = now()
      WHERE automation_id = ${automationId} AND source_event_id = ${sourceEventId}`);
    const a = await one<{ archived: boolean }>(tx, sql`SELECT archived_at IS NOT NULL AS archived FROM automation WHERE id = ${automationId}`);
    if (a?.archived) return void (await decide("archived"));
    if (d.record_id) {
      const recent = await one<{ n: number }>(tx, sql`
        SELECT count(*)::int AS n FROM automation_run
        WHERE automation_id = ${automationId} AND record_id = ${d.record_id}
          AND started_at > now() - make_interval(secs => ${RUN_RATE_LIMIT.windowMs / 1000})`);
      if ((recent?.n ?? 0) >= RUN_RATE_LIMIT.runs) return void (await decide("rate_limited"));
    }
    if (d.depth > 0) {
      // Sibling runs on different records spend the same root's budget.
      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`automation.root:${d.causal_root}`}, 0))`);
      const chain = await one<{ n: number }>(tx, sql`SELECT count(*)::int AS n FROM automation_run WHERE causal_root = ${d.causal_root}`);
      if ((chain?.n ?? 0) >= CASCADE_LIMIT.runs) return void (await decide("loop_capped"));
    }
    const v = await one<{ definition: { trigger: TriggerT; conditions?: unknown }; plan: Plan; match_version: number }>(tx, sql`
      SELECT definition, plan, match_version FROM automation_version WHERE automation_id = ${automationId} AND version = ${d.version}`);
    // A catch-all subscription can see both sourced and sourceless rules on the same board.
    if (d.event.kind === "recurrence.due" && !d.record_id && v!.plan.nodes.some(needsSource))
      return void (await decide("conditions_false"));
    const actor = await serviceActor(tx, automationId);
    const typeId = d.record_id ? await typeOfRecord(tx, d.workspace_id, d.record_id) : undefined;
    const defs = typeId ? await loadTypeDefs(tx, typeId) : null;
    const facts = await eventFacts(tx, d.event, defs, d.actor_kind);
    let go: boolean;
    try {
      const cond = v!.definition.conditions as Condition | undefined;
      go = await triggerPasses(tx, actor, automationId, v!.match_version, v!.definition.trigger, d.event, defs, facts)
        && (!cond || (defs && d.record_id
          ? await conditionHolds(tx, actor, defs, d.record_id, cond, facts)
          // No record: the same rule as a branch, never "conditions ignored".
          : constantTruth(cond, d.actor_kind)));
    } catch (e) {
      // The service principal can't read the record (not granted, or it moved): nothing to run.
      if (isDomainError(e) && e.code === "not_found") go = false;
      else throw e;
    }
    if (!go) return void (await decide("conditions_false"));
    const runId = await startRun(tx, {
      workspaceId: d.workspace_id, automationId, version: d.version, sourceEventId, event: d.event, recordId: d.record_id,
      causalRoot: d.causal_root, depth: d.depth, plan: v!.plan,
    });
    await tx.execute(sql`
      UPDATE automation_dispatch SET outcome = 'started', run_id = ${runId}, decided_at = now()
      WHERE automation_id = ${automationId} AND source_event_id = ${sourceEventId}`);
  });
}

export interface StartRun {
  workspaceId: Id; automationId: Id; version: number; sourceEventId: string; event: TriggerEvent; recordId: Id | null;
  causalRoot: string; depth: number; plan: Plan;
  rerunOf?: { runId: Id; choice: "original" | "current"; by: Id };
}

/** Pins the version, interpreter and config revision. */
export async function startRun(tx: Tx, s: StartRun): Promise<Id> {
  const id = newId();
  await tx.execute(sql`
    INSERT INTO automation_run (id, workspace_id, automation_id, version, interpreter_version, config_revision, source_event_id, event,
                                record_id, causal_root, depth, state, rerun_of, rerun_choice, rerun_by)
    SELECT ${id}, ${s.workspaceId}, ${s.automationId}, ${s.version}, ${INTERPRETER_VERSION}, w.config_revision, ${s.sourceEventId},
           ${JSON.stringify(s.event)}::jsonb, ${s.recordId}, ${s.causalRoot}, ${s.depth}, 'running',
           ${s.rerunOf?.runId ?? null}, ${s.rerunOf?.choice ?? null}, ${s.rerunOf?.by ?? null}
    FROM workspace w WHERE w.id = ${s.workspaceId}`);
  const first = s.plan.nodes[0]!;
  await enqueueJob(tx, "automation.node", { runId: id, nodeId: first.id, iteration: 0 }, { idempotencyKey: nodeJobKey(id, first.id, 0), queue: nodeQueue(s.plan, first.id) });
  return id;
}
