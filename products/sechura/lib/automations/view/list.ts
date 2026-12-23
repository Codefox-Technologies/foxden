import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { isDomainError } from "@/lib/core/errors";
import type { Id } from "@/lib/core/types";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import type { AutomationDefinitionT } from "@/lib/automations/contract";
import { getRun, listRuns, type RunSummary } from "@/lib/automations/engine/runs";
import { loadTypeDefs } from "@/lib/core/defs";
import { triggerText } from "./describe";
import { definitionOf, NEVER_LIVE, visibleAutomation, visibleAutomationIds } from "./visible";
import { neverWorks } from "../engine/publish";
import type { Condition } from "@/lib/core/query/ast";
import type { ObjectTypeDef } from "@/lib/core/types";

/**
 * An automation is seen by readers of a board it acts on; a run only by readers of its record (admins for
 * record-less runs); everything else is absent or `not_found`, never `forbidden`.
 */
/** `off`: it never started; saving it starts it. */
export type AutomationState = "live" | "off" | "archived" | "failing";

export interface AutomationListItem {
  id: Id; key: string; name: string; typeName: string; trigger: string; state: AutomationState;
  /** Why it can't run, or why its last run failed, when `state` is `failing`. */
  problem: string | null;
  /** Of the runs the reader can see, among the latest 200 overall. */
  recent: { succeeded: number; failed: number; waiting: number; running: number };
}

const stateOf = (a: { archived: boolean; off: boolean }, problem: string | null): AutomationState =>
  a.archived ? "archived" : a.off ? "off" : problem ? "failing" : "live";

function peopleIn(v: unknown): Id[] {
  if (!v || typeof v !== "object") return [];
  const o = v as { by?: unknown; principal?: unknown };
  return o.by === "user" && isUuid(o.principal) ? [o.principal] : Object.values(v).flatMap(peopleIn);
}

/**
 * Why a live automation doesn't work, in words. What it names can go after it was saved, and then it never
 * starts, or fails. `runs` are its latest, newest first.
 */
async function problemOf(tx: Tx, workspaceId: Id, d: AutomationDefinitionT, defs: ObjectTypeDef, runs: RunSummary[]): Promise<string | null> {
  const t = d.trigger;
  if (t.kind === "date.reached" && !defs.fields.some((f) => f.key === t.field && !f.archivedAt))
    return "The date it waits for was removed, so nothing starts it. Pick another date.";
  if (t.kind === "record.stage_changed") {
    const stages = defs.fields.filter((f) => f.type === "status" && !f.archivedAt && (!t.field || f.key === t.field)).flatMap((f) => defs.stages.get(f.id) ?? []);
    if ([t.from, t.to].some((k) => k && !stages.some((s) => s.key === k && !s.archivedAt))) return "A stage it waits for was removed, so nothing starts it. Pick another stage.";
  }
  if (t.kind === "webhook.received" || t.kind === "email.received") {
    const [what, key] = t.kind === "webhook.received" ? ["webhook", t.endpoint] : ["mailbox", t.mailbox];
    const e = await one<{ off: boolean }>(tx, sql`SELECT disabled_at IS NOT NULL AS off FROM inbound_endpoint WHERE workspace_id = ${workspaceId} AND kind = ${what} AND key = ${key}`);
    if (!e || e.off) return `The ${what === "webhook" ? "webhook endpoint" : "mailbox"} “${key}” ${e ? "is switched off" : "doesn't exist"}, so nothing starts it. A manager sets it up in Settings, Mail and webhooks.`;
  }
  const gates = [d.conditions, t.kind === "record.field_matches" ? t.where : undefined];
  const never = gates.reduce<string | null>((found, c) => found ?? (c ? neverWorks(c as Condition, defs, () => undefined) : null), null);
  if (never) return never;
  const people = peopleIn(d.actions);
  if (people.length) {
    const gone = await rows<{ name: string }>(tx, sql`SELECT name FROM principal WHERE workspace_id = ${workspaceId} AND deactivated_at IS NOT NULL AND id = ANY(${`{${people.join(",")}}`}::uuid[]) ORDER BY name`);
    if (gone.length) return `It names ${gone.map((p) => p.name).join(", ")}, who no longer ${gone.length === 1 ? "has" : "have"} access. Pick someone else.`;
  }
  const last = runs.find((r) => r.state === "succeeded" || r.state === "failed");
  return last?.state === "failed" ? `Its last run failed: ${last.error?.message ?? "a step didn't work."}` : null;
}

export async function listAutomations(tx: Tx, actor: Actor): Promise<AutomationListItem[]> {
  const visible = await visibleAutomationIds(tx, await loadAccessScope(tx, actor));
  if (!visible.size) return [];
  const r = await rows<{ id: Id; key: string; name: string; object_type_id: Id; archived: boolean; off: boolean; definition: AutomationDefinitionT }>(tx, sql`
    SELECT a.id, a.key, a.name, a.object_type_id, a.archived_at IS NOT NULL AS archived, ${NEVER_LIVE} AS off, v.definition
    FROM automation a JOIN automation_version v ON v.automation_id = a.id AND v.version = a.current_version
    WHERE a.workspace_id = ${actor.principal.workspaceId}
      AND a.id = ANY(ARRAY[${sql.join([...visible].map((x) => sql`${x}`), sql`, `)}]::uuid[])
    ORDER BY a.archived_at IS NOT NULL, lower(a.name), a.key`);
  const runs = await listRuns(tx, actor, { limit: 200 });
  const out: AutomationListItem[] = [];
  for (const a of r) {
    const defs = await loadTypeDefs(tx, a.object_type_id);
    const mine = runs.filter((x) => x.automationId === a.id);
    const count = (s: string) => mine.filter((x) => x.state === s).length;
    const problem = await problemOf(tx, actor.principal.workspaceId, a.definition, defs, mine);
    out.push({
      id: a.id, key: a.key, name: a.name, typeName: defs.name,
      trigger: triggerText(a.definition.trigger, { defs, lookup: () => undefined, boardName: () => "" }),
      state: stateOf(a, problem), problem: a.archived || a.off ? null : problem,
      recent: { succeeded: count("succeeded"), failed: count("failed"), waiting: count("waiting"), running: count("running") },
    });
  }
  return out;
}

export interface AutomationHead {
  id: Id; key: string; name: string; typeName: string; objectTypeId: Id; state: AutomationState;
  definition: AutomationDefinitionT;
  problem: string | null;
}

export async function getAutomation(tx: Tx, actor: Actor, keyOrId: string): Promise<AutomationHead> {
  const a = await visibleAutomation(tx, actor, keyOrId);
  const defs = await loadTypeDefs(tx, a.object_type_id);
  const definition = await definitionOf(tx, a.id, a.current_version);
  const problem = await problemOf(tx, actor.principal.workspaceId, definition, defs, await listRuns(tx, actor, { automationId: a.id, limit: 20 }));
  return {
    id: a.id, key: a.key, name: a.name, typeName: defs.name, objectTypeId: a.object_type_id, state: stateOf(a, problem),
    definition, problem: a.archived || a.off ? null : problem,
  };
}

export interface AttentionItem {
  effectId: string; runId: Id; automationName: string; automationKey: string; actionKind: string; recordId: Id | null; at: Date;
  /** One-click resend: emails only; the latest resend's state, if any. */
  resendable: boolean; resend: string | null;
}

const RESENDABLE = new Set(["send_email", "notify"]);

/** Only `uncertain` effects in runs the reader can see. */
export async function needsAttention(tx: Tx, actor: Actor, opts: { automationId?: Id; limit?: number } = {}): Promise<AttentionItem[]> {
  const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
  const fx = await rows<{ id: string; run_id: Id; action_kind: string; guarantee: string; updated_at: unknown; resend: string | null }>(tx, sql`
    SELECT e.id, e.run_id, e.action_kind, e.guarantee, e.updated_at,
           (SELECT r.state FROM email_resend r WHERE r.effect_id = e.id ORDER BY r.created_at DESC LIMIT 1) AS resend
    FROM effect e JOIN automation_run ar ON ar.id = e.run_id
    WHERE e.workspace_id = ${actor.principal.workspaceId} AND e.state = 'uncertain'
      ${isUuid(opts.automationId) ? sql`AND ar.automation_id = ${opts.automationId}` : sql``}
    ORDER BY e.updated_at DESC LIMIT ${limit * 4}`);
  const out: AttentionItem[] = [];
  const runs = new Map<Id, RunSummary | null>();
  for (const e of fx) {
    if (!runs.has(e.run_id)) {
      try { runs.set(e.run_id, await getRun(tx, actor, e.run_id)); } catch (err) { if (!isDomainError(err)) throw err; runs.set(e.run_id, null); }
    }
    const run = runs.get(e.run_id);
    if (!run) continue;
    out.push({
      effectId: e.id, runId: e.run_id, automationName: run.automationName, automationKey: run.automationKey, actionKind: e.action_kind,
      recordId: run.recordId, at: toDate(e.updated_at)!, resendable: RESENDABLE.has(e.action_kind) && e.guarantee === "at_most_once_uncertain", resend: e.resend,
    });
    if (out.length >= limit) break;
  }
  return out;
}

/** State only: an SMTP error can quote outside text. */
export async function resendsOf(tx: Tx, actor: Actor, runId: Id): Promise<Array<{ effectId: string; state: string; at: Date }>> {
  await getRun(tx, actor, runId);
  const r = await rows<{ effect_id: string; state: string; created_at: unknown }>(tx, sql`
    SELECT r.effect_id, r.state, r.created_at FROM email_resend r JOIN effect e ON e.id = r.effect_id
    WHERE e.run_id = ${runId} ORDER BY r.created_at`);
  return r.map((x) => ({ effectId: x.effect_id, state: x.state, at: toDate(x.created_at)! }));
}
