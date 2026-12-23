import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { loadTypeDefs, typeOfRecord } from "@/lib/core/defs";
import { DomainError, notFound } from "@/lib/core/errors";
import { loadRecords } from "@/lib/core/records/rows";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { TriggerEvent } from "../contract";
import { startRun } from "./dispatch";
import { loadPlan, lockRun } from "./run";
import { cancelWaits } from "./waits";

/**
 * Who sees a run: its automation must act on a board the reader holds a grant on, AND the reader must be
 * able to read the run's record now. A run with no record is visible only to admins who can read every one
 * of the scope boards. Anything else is `not_found`, never `forbidden`.
 * Inside a visible run, a node whose subject the reader can't read shows its kind and state only.
 */

export interface RunSummary {
  id: Id; automationId: Id; automationKey: string; automationName: string; version: number;
  state: string; recordId: Id | null; triggerKind: string; depth: number;
  rerunOf: Id | null; rerunChoice: string | null; error: { code: string; message: string } | null;
  startedAt: Date; finishedAt: Date | null;
}
export interface RunNodeView {
  nodeId: string; iteration: number; kind: string; state: string;
  output: Record<string, unknown> | null; error: { code: string; message: string } | null;
  effect: { id: string; state: string; guarantee: string } | null;
}
export interface RunView extends RunSummary { nodes: RunNodeView[] }

const isAdmin = (a: Actor) => capabilitiesOf(a).has("config.approve");

/** Automations acting on at least one board the reader holds a grant on. */
async function visibleAutomations(tx: Tx, scope: AccessScope): Promise<Set<Id>> {
  const boards = [...scope.grants.keys()];
  if (!boards.length) return new Set();
  const r = await rows<{ automation_id: Id }>(tx, sql`
    SELECT DISTINCT automation_id FROM automation_grant
    WHERE scope AND board_id = ANY(ARRAY[${sql.join(boards.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
  return new Set(r.map((x) => x.automation_id));
}

async function readableIds(tx: Tx, scope: AccessScope, ids: Id[]): Promise<Set<Id>> {
  const out = new Set<Id>();
  const byType = new Map<Id, Id[]>();
  for (const id of new Set(ids)) {
    const t = isUuid(id) ? await typeOfRecord(tx, scope.actor.principal.workspaceId, id) : undefined;
    if (t) byType.set(t, [...(byType.get(t) ?? []), id]);
  }
  for (const [t, tIds] of byType) {
    const defs = await loadTypeDefs(tx, t);
    for (const l of await loadRecords(tx, defs, tIds)) if (canReadRecord(scope, recordAccessView(defs, l.row))) out.add(l.row.id);
  }
  return out;
}

interface RunRowX {
  id: Id; automation_id: Id; key: string; name: string; version: number; state: string; record_id: Id | null; event: TriggerEvent;
  depth: number; rerun_of: Id | null; rerun_choice: string | null; error: { code: string; message: string; recordId?: Id | null } | null;
  started_at: unknown; finished_at: unknown;
}

const HIDDEN_FAILURE = "This step failed.";

/** Only a reader of the record the failed node acted on sees the message. */
const summary = (r: RunRowX, readable: Set<Id>): RunSummary => ({
  id: r.id, automationId: r.automation_id, automationKey: r.key, automationName: r.name, version: r.version, state: r.state,
  recordId: r.record_id, triggerKind: r.event.kind, depth: r.depth, rerunOf: r.rerun_of, rerunChoice: r.rerun_choice,
  error: r.error ? { code: r.error.code, message: !r.error.recordId || readable.has(r.error.recordId) ? r.error.message : HIDDEN_FAILURE } : null,
  startedAt: toDate(r.started_at)!, finishedAt: toDate(r.finished_at),
});

const RUN_SELECT = sql`SELECT r.*, a.key, a.name FROM automation_run r JOIN automation a ON a.id = r.automation_id`;

/**
 * If an admin who can't read a scope board saw the record-less runs (the misses of a `find_record`), the
 * missing hits would say which event values exist on that board.
 */
export async function wholeScopeAutomations(tx: Tx, scope: AccessScope, ids: Id[]): Promise<Set<Id>> {
  if (!ids.length) return new Set();
  const r = await rows<{ automation_id: Id; board_id: Id }>(tx, sql`
    SELECT automation_id, board_id FROM automation_grant
    WHERE scope AND automation_id = ANY(ARRAY[${sql.join([...new Set(ids)].map((i) => sql`${i}`), sql`, `)}]::uuid[])`);
  const out = new Set(ids);
  for (const g of r) if (!scope.grants.has(g.board_id)) out.delete(g.automation_id);
  return out;
}

async function visible(tx: Tx, actor: Actor, scope: AccessScope, runs: RunRowX[]): Promise<RunRowX[]> {
  const autos = await visibleAutomations(tx, scope);
  const readable = await readableIds(tx, scope, runs.flatMap((r) => (r.record_id ? [r.record_id] : [])));
  const whole = isAdmin(actor) ? await wholeScopeAutomations(tx, scope, runs.filter((r) => !r.record_id).map((r) => r.automation_id)) : new Set<Id>();
  return runs.filter((r) => autos.has(r.automation_id) && (r.record_id ? readable.has(r.record_id) : whole.has(r.automation_id)));
}

export async function listRuns(tx: Tx, actor: Actor, opts: { automationId?: Id; recordId?: Id; limit?: number } = {}): Promise<RunSummary[]> {
  const scope = await loadAccessScope(tx, actor);
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const raw = await rows<RunRowX>(tx, sql`
    ${RUN_SELECT}
    WHERE r.workspace_id = ${actor.principal.workspaceId}
      ${isUuid(opts.automationId) ? sql`AND r.automation_id = ${opts.automationId}` : sql``}
      ${isUuid(opts.recordId) ? sql`AND r.record_id = ${opts.recordId}` : sql``}
    ORDER BY r.started_at DESC, r.id DESC LIMIT ${limit * 4}`);
  const shown = (await visible(tx, actor, scope, raw)).slice(0, limit);
  const readable = await readableIds(tx, scope, shown.flatMap((r) => (r.error?.recordId ? [r.error.recordId] : [])));
  return shown.map((r) => summary(r, readable));
}

const RECORD_KEYS = ["recordId", "createdRecordId"] as const;
const RECORD_LISTS = ["createdRecordIds", "items"] as const;

/** A node's output as this reader may see it. */
function presentOutput(kind: string, output: Record<string, unknown> | null, readable: Set<Id>, hiddenField = false): Record<string, unknown> | null {
  if (!output) return null;
  if (kind === "for_each" && output.kind !== "record") return { kind: output.kind, count: Array.isArray(output.items) ? output.items.length : 0 };
  const subject = output.recordId as Id | undefined;
  if (subject && !readable.has(subject)) return null; // A hidden subject: nothing it did is shown.
  if (hiddenField) return { recordId: subject ?? null };
  const out: Record<string, unknown> = { ...output };
  for (const k of RECORD_KEYS) if (typeof out[k] === "string" && !readable.has(out[k] as Id)) out[k] = null;
  for (const k of RECORD_LISTS) if (Array.isArray(out[k])) out[k] = (out[k] as Id[]).filter((x) => readable.has(x));
  if (Array.isArray(out.rows)) out.rows = (out.rows as unknown[]).length; // system row ids: a count only
  if (out.event !== undefined) delete out.event; // wait payloads can come from outside
  // Outside data: the viewer learns only whether it was kept, never its values or keys.
  if (kind === "call_webhook" && "response" in out) out.response = out.response ? "kept" : null;
  // Outside data: "kept", its size and model, never its words.
  if (kind === "ai_step" && "response" in out) out.response = out.response ? "kept" : null;
  return out;
}

export async function getRun(tx: Tx, actor: Actor, runId: Id): Promise<RunView> {
  if (!isUuid(runId)) throw notFound("run");
  const scope = await loadAccessScope(tx, actor);
  const r = await one<RunRowX>(tx, sql`${RUN_SELECT} WHERE r.id = ${runId} AND r.workspace_id = ${actor.principal.workspaceId}`);
  if (!r || !(await visible(tx, actor, scope, [r])).length) throw notFound("run");
  const nodes = await rows<{ node_id: string; iteration: number; kind: string; state: string; output: Record<string, unknown> | null; error: { code: string; message: string } | null; e_id: string | null; e_state: string | null; e_guarantee: string | null }>(tx, sql`
    SELECT n.node_id, n.iteration, n.kind, n.state, n.output, n.error, e.id AS e_id, e.state AS e_state, e.guarantee AS e_guarantee
    FROM run_node n LEFT JOIN effect e ON e.run_id = n.run_id AND e.node_id = n.node_id AND e.iteration = n.iteration
    WHERE n.run_id = ${runId} ORDER BY n.started_at, n.node_id, n.iteration`);
  const ids: Id[] = r.error?.recordId ? [r.error.recordId] : [];
  for (const n of nodes) {
    const o = n.output ?? {};
    for (const k of RECORD_KEYS) if (typeof o[k] === "string") ids.push(o[k] as Id);
    for (const k of RECORD_LISTS) if (Array.isArray(o[k])) ids.push(...(o[k] as Id[]));
  }
  const readable = await readableIds(tx, scope, ids);
  // Outputs that name a field hidden from this reader: such a step shows only its record, never the field or
  // its value.
  const hiddenOut = new Set<typeof nodes[number]>();
  if (scope.rules.hidden.size) {
    for (const n of nodes) {
      const o = n.output;
      if (!o || typeof o.field !== "string" || typeof o.recordId !== "string") continue;
      const t = await typeOfRecord(tx, actor.principal.workspaceId, o.recordId as Id);
      const f = t ? (await loadTypeDefs(tx, t)).fields.find((x) => x.key === o.field) : undefined;
      if (!f || scope.rules.hidden.has(f.id)) hiddenOut.add(n);
    }
  }
  return {
    ...summary(r, readable),
    nodes: nodes.map((n) => {
      const out = presentOutput(n.kind, n.output, readable, hiddenOut.has(n));
      const hidden = !!n.output?.recordId && !readable.has(n.output.recordId as Id);
      return {
        nodeId: n.node_id, iteration: n.iteration, kind: n.kind, state: n.state, output: out,
        error: n.error ? (hidden ? { code: n.error.code, message: HIDDEN_FAILURE } : n.error) : null,
        effect: n.e_id ? { id: n.e_id, state: n.e_state!, guarantee: n.e_guarantee! } : null,
      };
    }),
  };
}

/** The choice of version is recorded. */
export async function rerunRun(tx: Tx, actor: Actor, runId: Id, choice: "original" | "current"): Promise<Id> {
  await getRun(tx, actor, runId); // not_found unless the reader may see it
  requireCapability(actor, "config.approve");
  const run = await lockRun(tx, runId);
  if (!run) throw notFound("run");
  if (run.state !== "failed" && run.state !== "cancelled") throw new DomainError("validation", "Only a failed or cancelled run can be re-run.");
  const a = await one<{ current_version: number; archived: boolean }>(tx, sql`
    SELECT current_version, archived_at IS NOT NULL AS archived FROM automation WHERE id = ${run.automation_id}`);
  if (a!.archived) throw new DomainError("validation", "That automation is archived.");
  const version = choice === "original" ? run.version : a!.current_version;
  return startRun(tx, {
    workspaceId: run.workspace_id, automationId: run.automation_id, version, sourceEventId: run.source_event_id, event: run.event,
    recordId: run.record_id, causalRoot: run.causal_root, depth: run.depth, plan: await loadPlan(tx, run.automation_id, version),
    rerunOf: { runId, choice, by: actor.principal.id },
  });
}

export async function cancelRun(tx: Tx, actor: Actor, runId: Id): Promise<boolean> {
  await getRun(tx, actor, runId);
  requireCapability(actor, "config.approve");
  return cancelRunUnchecked(tx, runId);
}

export async function cancelRunUnchecked(tx: Tx, runId: Id): Promise<boolean> {
  const run = await lockRun(tx, runId);
  if (!run) return false;
  const r = await rows(tx, sql`
    UPDATE automation_run SET state = 'cancelled', finished_at = now()
    WHERE id = ${runId} AND state IN ('running','waiting') RETURNING id`);
  if (!r.length) return false;
  await cancelWaits(tx, runId);
  return true;
}
