import { sql } from "drizzle-orm";
import { ENTITY_KEY_RE } from "@/lib/config/keys";
import { z } from "zod/v3";
import type { Actor } from "@/lib/access/actor";
import { requireCapability } from "@/lib/access/capabilities";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { checkTargetRange, currentCalendarVersionId } from "../calendar/calendar";
import { loadTypeDefs } from "../defs";
import { DomainError, notFound } from "../errors";
import type { FieldDef, Id, ObjectTypeDef } from "../types";
import { assertNoLiveRunsUse } from "@/lib/automations/engine/live-refs";
import { rolesOf } from "../roles";

/**
 * Every edit is a new immutable version; a clock pins the version it started with. The stored definition
 * holds ids, so renames don't move it. The lowest rank that matches a record wins: one auto-started clock
 * per record; `start_sla` can add a named one.
 */

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);

export const TARGET_CLOCKS = ["business", "elapsed"] as const;
const StoredTarget = z.object({ minutes: z.number().int().min(1).max(525_600), clock: z.enum(TARGET_CLOCKS) }).strict();

const StoredMetBy = z.discriminatedUnion("kind", [
  /** The controlling field first leaves the stage the clock started in. */
  z.object({ kind: z.literal("left_start_stage") }).strict(),
  /** The team's first comment visible to the client (a client's own portal comment never counts). */
  z.object({ kind: z.literal("client_comment") }).strict(),
  /** A person field gets a value. */
  z.object({ kind: z.literal("assigned"), fieldId: z.string().uuid() }).strict(),
  /** A visit or booking is scheduled against the record. */
  z.object({ kind: z.literal("booking_scheduled") }).strict(),
  /** The controlling field enters a named stage. */
  z.object({ kind: z.literal("stage"), stageId: z.string().uuid() }).strict(),
]);

export const StoredDefinition = z.object({
  statusFieldId: z.string().uuid(),
  match: z.object({
    boardIds: z.array(z.string().uuid()).max(100).optional(),
    fields: z.array(z.object({ fieldId: z.string().uuid(), anyOf: z.array(z.string().min(1).max(200)).min(1).max(100) }).strict()).max(10).optional(),
    /**
     * Private boards left out: a board-less policy made through a change set is an admin's to approve, and an
     * admin never changes a private board.
     */
    nonPrivateOnly: z.literal(true).optional(),
  }).strict(),
  start: z.discriminatedUnion("on", [
    z.object({ on: z.literal("created") }).strict(),
    z.object({ on: z.literal("stage"), stageId: z.string().uuid() }).strict(),
  ]),
  response: z.object({ target: StoredTarget, metBy: StoredMetBy }).strict().optional(),
  resolution: z.object({ target: StoredTarget }).strict().optional(),
  reopen: z.enum(["restart", "stay_met"]),
  /** Warning thresholds in thousandths of the target (750 = 75 %). The breach is 1000. */
  warnAt: z.array(z.number().int().min(1).max(999)).max(5),
}).strict();
export type SlaDefinition = z.infer<typeof StoredDefinition>;
export type SlaTarget = "response" | "resolution";

const TargetInput = z.object({
  minutes: z.number().int().positive().optional(),
  hours: z.number().positive().optional(),
  clock: z.enum(TARGET_CLOCKS).default("business"),
}).strict().refine((t) => (t.minutes === undefined) !== (t.hours === undefined), "give minutes or hours");

const MetByInput = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("left_start_stage") }).strict(),
  z.object({ kind: z.literal("client_comment") }).strict(),
  z.object({ kind: z.literal("assigned"), field: z.string() }).strict(),
  z.object({ kind: z.literal("booking_scheduled") }).strict(),
  z.object({ kind: z.literal("stage"), stage: z.string() }).strict(),
]);

export const PolicyInput = z.object({
  statusField: z.string().optional(),
  match: z.object({
    boards: z.array(z.string()).max(100).optional(),
    fields: z.array(z.object({ field: z.string(), anyOf: z.array(z.string().min(1).max(200)).min(1).max(100) }).strict()).max(10).optional(),
    /** Set by the change-set path when no boards are named. */
    nonPrivateOnly: z.boolean().optional(),
  }).strict().default({}),
  start: z.discriminatedUnion("on", [
    z.object({ on: z.literal("created") }).strict(),
    z.object({ on: z.literal("stage"), stage: z.string() }).strict(),
  ]).default({ on: "created" }),
  response: z.object({ target: TargetInput, metBy: MetByInput }).strict().optional(),
  resolution: z.object({ target: TargetInput }).strict().optional(),
  reopen: z.enum(["restart", "stay_met"]).default("restart"),
  /** Fractions of the target, e.g. [0.75]. */
  warnAt: z.array(z.number().gt(0).lt(1)).max(5).default([0.75]),
  /** Calendar key or id; omitted = the workspace default when a clock starts. */
  calendar: z.string().nullable().optional(),
}).strict();
export type PolicyInputT = z.input<typeof PolicyInput>;

function statusFieldOf(defs: ObjectTypeDef, key: string | undefined): FieldDef {
  const live = defs.fields.filter((f) => f.type === "status" && !f.archivedAt);
  // The type's main status: its role, else its first.
  const f = key ? live.find((x) => x.key === key) : rolesOf(defs).status ?? live[0];
  if (!f) throw invalid(key ? `${defs.name} has no status field "${key}".` : `${defs.name} has no status field.`, { field: "statusField" });
  return f;
}

function stageOf(defs: ObjectTypeDef, statusField: FieldDef, key: string, what: string): Id {
  const s = (defs.stages.get(statusField.id) ?? []).find((x) => x.key === key && !x.archivedAt);
  if (!s) throw invalid(`${statusField.name} has no stage "${key}".`, { field: what });
  return s.id;
}

/** Choice labels become ids; everything else as given. */
function matchValues(f: FieldDef, anyOf: string[]): string[] {
  if (f.type === "select" || f.type === "multi_select" || f.type === "tags") {
    return anyOf.map((v) => {
      const c = (f.options.choices ?? []).find((x) => x.id === v || x.label.toLowerCase() === v.toLowerCase());
      if (!c) throw invalid(`${f.name} has no option "${v}".`, { field: "match" });
      return c.id;
    });
  }
  if (["person", "people", "link", "team"].includes(f.type) && !anyOf.every(isUuid)) throw invalid(`${f.name} matches by id.`, { field: "match" });
  return anyOf;
}

const minutesOf = (t: z.infer<typeof TargetInput>) => {
  const m = t.minutes ?? Math.round((t.hours ?? 0) * 60);
  if (m < 1 || m > 525_600) throw invalid("Targets are between a minute and a year.", { field: "target" });
  return m;
};

async function resolveDefinition(tx: Tx, actor: Actor, defs: ObjectTypeDef, raw: unknown): Promise<{ def: SlaDefinition; calendarId: Id | null }> {
  const r = PolicyInput.safeParse(raw);
  if (!r.success) throw invalid("That SLA policy isn't valid.", { issues: r.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`) });
  const v = r.data;
  if (!v.response && !v.resolution) throw invalid("A policy needs a response or a resolution target.");
  const status = statusFieldOf(defs, v.statusField);
  const ws = actor.principal.workspaceId;

  const boardIds: Id[] = [];
  for (const b of v.match.boards ?? []) {
    const row = await one<{ id: Id }>(tx, sql`
      SELECT id FROM board WHERE workspace_id = ${ws} AND object_type_id = ${defs.id} AND ${isUuid(b) ? sql`id = ${b}` : sql`key = ${b}`}`);
    if (!row) throw invalid(`No ${defs.name} board "${b}".`, { field: "match" });
    boardIds.push(row.id);
  }
  const fields = (v.match.fields ?? []).map((m) => {
    const f = defs.fields.find((x) => x.key === m.field && !x.archivedAt);
    if (!f) throw invalid(`"${m.field}" isn't a field of ${defs.name}.`, { field: "match" });
    return { fieldId: f.id, anyOf: matchValues(f, m.anyOf) };
  });

  let metBy: z.infer<typeof StoredMetBy> | undefined;
  if (v.response) {
    const mb = v.response.metBy;
    if (mb.kind === "assigned") {
      const f = defs.fields.find((x) => x.key === mb.field && !x.archivedAt);
      if (!f || (f.type !== "person" && f.type !== "people")) throw invalid(`"${mb.field}" isn't a person field of ${defs.name}.`, { field: "response" });
      metBy = { kind: "assigned", fieldId: f.id };
    } else if (mb.kind === "stage") metBy = { kind: "stage", stageId: stageOf(defs, status, mb.stage, "response") };
    else metBy = mb;
  }

  let calendarId: Id | null = null;
  if (v.calendar) {
    const c = await one<{ id: Id }>(tx, sql`
      SELECT id FROM business_calendar WHERE workspace_id = ${ws} AND archived_at IS NULL AND ${isUuid(v.calendar) ? sql`id = ${v.calendar}` : sql`key = ${v.calendar}`}`);
    if (!c) throw invalid(`No calendar "${v.calendar}".`, { field: "calendar" });
    calendarId = c.id;
  }

  const def: SlaDefinition = {
    statusFieldId: status.id,
    match: { ...(boardIds.length ? { boardIds } : {}), ...(fields.length ? { fields } : {}), ...(!boardIds.length && v.match.nonPrivateOnly ? { nonPrivateOnly: true as const } : {}) },
    start: v.start.on === "created" ? { on: "created" } : { on: "stage", stageId: stageOf(defs, status, v.start.stage, "start") },
    ...(v.response ? { response: { target: { minutes: minutesOf(v.response.target), clock: v.response.target.clock }, metBy: metBy! } } : {}),
    ...(v.resolution ? { resolution: { target: { minutes: minutesOf(v.resolution.target), clock: v.resolution.target.clock } } } : {}),
    reopen: v.reopen,
    warnAt: [...new Set(v.warnAt.map((x) => Math.round(x * 1000)))].filter((x) => x >= 1 && x <= 999).sort((a, b) => a - b),
  };
  const longest = Math.max(...[def.response, def.resolution].map((t) => t?.target.clock === "business" ? t.target.minutes : 0));
  if (longest) await checkTargetRange(tx, await currentCalendarVersionId(tx, ws, calendarId), longest);
  return { def: StoredDefinition.parse(def), calendarId };
}

export interface PolicyRef { id: Id; key: string; version: number }

export async function createSlaPolicy(
  tx: Tx, actor: Actor, input: { key: string; name: string; objectType: string; rank?: number } & PolicyInputT,
): Promise<PolicyRef> {
  requireCapability(actor, "config.approve");
  const { key, name, objectType, rank, ...rest } = input;
  if (!ENTITY_KEY_RE.test(key)) throw invalid("Keys are lower-case letters, digits and underscores.", { field: "key" });
  const nm = typeof name === "string" ? name.trim() : "";
  if (!nm || nm.length > 120) throw invalid("A policy needs a name.", { field: "name" });
  const ws = actor.principal.workspaceId;
  const t = await one<{ id: Id }>(tx, sql`
    SELECT id FROM object_type WHERE workspace_id = ${ws} AND archived_at IS NULL AND ${isUuid(objectType) ? sql`id = ${objectType}` : sql`key = ${objectType}`}`);
  if (!t) throw invalid(`No object type "${objectType}".`, { field: "objectType" });
  const defs = await loadTypeDefs(tx, t.id);
  const { def, calendarId } = await resolveDefinition(tx, actor, defs, rest);
  const id = newId();
  const ins = await one<{ id: Id }>(tx, sql`
    INSERT INTO sla_policy (id, workspace_id, object_type_id, key, name, rank, current_version, created_by)
    VALUES (${id}, ${ws}, ${t.id}, ${key}, ${nm}, ${Number.isInteger(rank) ? rank! : 100}, 1, ${actor.principal.id})
    ON CONFLICT (workspace_id, key) DO NOTHING RETURNING id`);
  if (!ins) throw invalid("A policy with that key already exists.", { field: "key" });
  await tx.execute(sql`
    INSERT INTO sla_policy_version (policy_id, version, definition, calendar_id, calendar_version_id, calendar_pinned, created_by)
    VALUES (${id}, 1, ${JSON.stringify(def)}::jsonb, ${calendarId}, ${await currentCalendarVersionId(tx, ws, calendarId)}, true, ${actor.principal.id})`);
  return { id, key, version: 1 };
}

/** The whole definition. Running clocks keep theirs. */
export async function reviseSlaPolicy(tx: Tx, actor: Actor, input: { policyId: Id } & PolicyInputT): Promise<PolicyRef> {
  requireCapability(actor, "config.approve");
  const { policyId, ...rest } = input;
  const p = await one<{ id: Id; key: string; object_type_id: Id; current_version: number }>(tx, sql`
    SELECT id, key, object_type_id, current_version FROM sla_policy
    WHERE id = ${policyId} AND workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL FOR UPDATE`);
  if (!p) throw notFound("SLA policy");
  const defs = await loadTypeDefs(tx, p.object_type_id);
  const { def, calendarId } = await resolveDefinition(tx, actor, defs, rest);
  // Past every version, not the current one: a portable import adds history versions above it.
  const version = (await one<{ v: number }>(tx, sql`SELECT max(version)::int + 1 AS v FROM sla_policy_version WHERE policy_id = ${p.id}`))!.v;
  await tx.execute(sql`
    INSERT INTO sla_policy_version (policy_id, version, definition, calendar_id, calendar_version_id, calendar_pinned, created_by)
    VALUES (${p.id}, ${version}, ${JSON.stringify(def)}::jsonb, ${calendarId}, ${await currentCalendarVersionId(tx, actor.principal.workspaceId, calendarId)}, true, ${actor.principal.id})`);
  await tx.execute(sql`UPDATE sla_policy SET current_version = ${version} WHERE id = ${p.id}`);
  return { id: p.id, key: p.key, version };
}

/** Running clocks carry on with their pinned version. Refused while a live automation run names it. */
export async function archiveSlaPolicy(tx: Tx, actor: Actor, policyId: Id): Promise<void> {
  requireCapability(actor, "config.approve");
  await assertNoLiveRunsUse(tx, actor.principal.workspaceId, "slaPolicies", policyId, "this SLA policy");
  const r = await one<{ id: Id }>(tx, sql`
    UPDATE sla_policy SET archived_at = now() WHERE id = ${policyId} AND workspace_id = ${actor.principal.workspaceId} AND archived_at IS NULL RETURNING id`);
  if (!r) throw notFound("SLA policy");
}

export interface PolicyVersion {
  policyId: Id; version: number; def: SlaDefinition; calendarId: Id | null;
  /**
   * The calendar version current when this policy version was approved (`pinned`; null = round the clock).
   * Clocks on PRIVATE boards use it, so an admin's calendar edit reaches them only when the owner
   * re-approves the policy; other boards follow the calendar's current version.
   */
  pinnedCalendar: { pinned: boolean; versionId: Id | null };
}

/** Versions are immutable: cached for the process's life. */
const versions = new Map<string, PolicyVersion>();

export async function loadPolicyVersion(tx: Tx, policyId: Id, version: number): Promise<PolicyVersion> {
  const k = `${policyId}:${version}`;
  const hit = versions.get(k);
  if (hit) return hit;
  const r = await one<{ definition: unknown; calendar_id: Id | null; calendar_version_id: Id | null; calendar_pinned: boolean }>(tx, sql`
    SELECT definition, calendar_id, calendar_version_id, calendar_pinned FROM sla_policy_version WHERE policy_id = ${policyId} AND version = ${version}`);
  if (!r) throw notFound("SLA policy");
  const pv: PolicyVersion = {
    policyId, version, def: StoredDefinition.parse(r.definition), calendarId: r.calendar_id,
    pinnedCalendar: { pinned: r.calendar_pinned, versionId: r.calendar_version_id },
  };
  versions.set(k, pv);
  return pv;
}

/** At their current versions, in rank order. */
export async function livePolicies(tx: Tx, objectTypeId: Id): Promise<PolicyVersion[]> {
  const ps = await rows<{ id: Id; current_version: number }>(tx, sql`
    SELECT id, current_version FROM sla_policy WHERE object_type_id = ${objectTypeId} AND archived_at IS NULL
    ORDER BY rank, created_at, id`);
  const out: PolicyVersion[] = [];
  for (const p of ps) out.push(await loadPolicyVersion(tx, p.id, p.current_version));
  return out;
}

export async function policyRow(tx: Tx, workspaceId: Id, policy: string): Promise<{ id: Id; objectTypeId: Id; currentVersion: number } | null> {
  const r = await one<{ id: Id; object_type_id: Id; current_version: number }>(tx, sql`
    SELECT id, object_type_id, current_version FROM sla_policy
    WHERE workspace_id = ${workspaceId} AND archived_at IS NULL AND ${isUuid(policy) ? sql`id = ${policy}` : sql`key = ${policy}`}`);
  return r ? { id: r.id, objectTypeId: r.object_type_id, currentVersion: r.current_version } : null;
}
