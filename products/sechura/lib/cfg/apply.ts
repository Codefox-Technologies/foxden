import { sql } from "drizzle-orm";
import { loadActor, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import type { Resolver } from "@/lib/changesets/execute";
import type { ConfigOp, OpOf } from "@/lib/changesets/ops";
import { calendarChanged, currentCalendarVersionId, createCalendar, reviseCalendar, type CalendarInputT } from "@/lib/core/calendar/calendar";
import { DomainError } from "@/lib/core/errors";
import { insertRecurrenceRule, resumeRecurrenceRule, type RuleInputT } from "@/lib/core/recurrence/rules";
import { archiveSlaPolicy, createSlaPolicy, reviseSlaPolicy, StoredDefinition, type PolicyInputT } from "@/lib/core/sla/policy";
import { readableRecordRefs } from "@/lib/core/time/readable";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { loadTypeDefs } from "@/lib/core/defs";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid } from "@/lib/ids";
import { rolesOf } from "@/lib/core/roles";

/**
 * Calendars, SLA policies and recurrence rules as change-set operations, all behavioural. Each private
 * board's owner approves, and an admin anything else. A board the proposer can't read is reported exactly
 * like a missing one, and so is a policy or rule that names it.
 */

export type CfgOp =
  | OpOf<"create_calendar"> | OpOf<"update_calendar"> | OpOf<"archive_calendar"> | OpOf<"restore_calendar">
  | OpOf<"create_sla_policy"> | OpOf<"update_sla_policy"> | OpOf<"archive_sla_policy"> | OpOf<"restore_sla_policy">
  | OpOf<"create_recurrence_rule"> | OpOf<"archive_recurrence_rule"> | OpOf<"restore_recurrence_rule">;

export const CFG_OPS = new Set([
  "create_calendar", "update_calendar", "archive_calendar", "restore_calendar",
  "create_sla_policy", "update_sla_policy", "archive_sla_policy", "restore_sla_policy",
  "create_recurrence_rule", "archive_recurrence_rule", "restore_recurrence_rule",
]);
export const isCfgOp = (op: ConfigOp): op is CfgOp => CFG_OPS.has(op.op);

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);
const unknown = (what: string, key: string) => new DomainError("validation", `There's no ${what} "${key}".`, { code: "unknown_reference" });
const obj = (v: unknown): Record<string, unknown> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {});

/** An existing board id the proposer can't read hides whatever names it. */
async function hidden(r: Resolver, tx: Tx, ws: Id, ids: Id[]): Promise<boolean> {
  if (!ids.length) return false;
  const found = await rows<{ id: Id }>(tx, sql`
    SELECT id FROM board WHERE workspace_id = ${ws} AND id = ANY(ARRAY[${sql.join(ids.map((b) => sql`${b}`), sql`, `)}]::uuid[])`);
  return found.some((b) => r.hides(b.id));
}

export interface SlaPolicyRow { id: Id; key: string; name: string; object_type_id: Id; current_version: number; archived: boolean; boardIds: Id[] }

export async function slaPolicyByKey(tx: Tx, r: Resolver, ws: Id, key: string, opts: { archived?: boolean } = {}): Promise<SlaPolicyRow> {
  const p = await one<{ id: Id; key: string; name: string; object_type_id: Id; current_version: number; archived: boolean; definition: unknown }>(tx, sql`
    SELECT p.id, p.key, p.name, p.object_type_id, p.current_version, p.archived_at IS NOT NULL AS archived, v.definition
    FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    WHERE p.workspace_id = ${ws} AND p.key = ${key}`);
  if (!p || (p.archived && !opts.archived)) throw unknown("SLA policy", key);
  const boardIds = StoredDefinition.parse(p.definition).match.boardIds ?? [];
  if (await hidden(r, tx, ws, boardIds)) throw unknown("SLA policy", key);
  return { id: p.id, key: p.key, name: p.name, object_type_id: p.object_type_id, current_version: p.current_version, archived: p.archived, boardIds };
}

export interface RuleRow { id: Id; board_id: Id; create_board: Id | null; source_record_id: Id | null; active: boolean }

export async function ruleByKey(tx: Tx, r: Resolver, ws: Id, key: string): Promise<RuleRow> {
  const x = await one<{ id: Id; board_id: Id; create_spec: { board?: string } | null; source_record_id: Id | null; active: boolean }>(tx, sql`
    SELECT id, board_id, create_spec, source_record_id, active FROM recurrence_rule WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!x) throw unknown("recurrence rule", key);
  const createBoard = x.create_spec?.board && isUuid(x.create_spec.board) ? x.create_spec.board : null;
  if (await hidden(r, tx, ws, [x.board_id, ...(createBoard ? [createBoard] : [])])) throw unknown("recurrence rule", key);
  return { id: x.id, board_id: x.board_id, create_board: createBoard, source_record_id: x.source_record_id, active: x.active };
}

async function calendarByKey(tx: Tx, ws: Id, key: string, opts: { archived?: boolean } = {}) {
  const c = await one<{ id: Id; name: string; is_default: boolean; archived: boolean }>(tx, sql`
    SELECT id, name, is_default, archived_at IS NOT NULL AS archived FROM business_calendar WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!c || (c.archived && !opts.archived)) throw unknown("calendar", key);
  return c;
}

/** Unknown and hidden boards are skipped: the preview run refuses them. */
async function boardsNamed(r: Resolver, keys: unknown[]): Promise<Id[]> {
  const out: Id[] = [];
  for (const k of keys) {
    if (typeof k !== "string") continue;
    try { out.push((await r.board(k, { archived: true })).id); } catch { /* refused by the preview run */ }
  }
  return out;
}

/**
 * `defaultScope`: it also reaches boards nobody owns for it, so an admin approves. Calendars name no
 * board: admin.
 */
export async function cfgReach(tx: Tx, r: Resolver, ws: Id, op: CfgOp): Promise<{ boardIds: Id[]; defaultScope: boolean }> {
  switch (op.op) {
    case "create_calendar": case "update_calendar": case "archive_calendar": case "restore_calendar":
      return { boardIds: [], defaultScope: true };
    case "create_sla_policy": {
      const named = (obj(obj(op.definition).match).boards as unknown[] | undefined) ?? [];
      return { boardIds: await boardsNamed(r, named), defaultScope: !named.length };
    }
    case "update_sla_policy": case "archive_sla_policy": case "restore_sla_policy": {
      let current: SlaPolicyRow | null = null;
      try { current = await slaPolicyByKey(tx, r, ws, op.key, { archived: true }); } catch { /* refused by the preview run */ }
      const ids = new Set(current?.boardIds ?? []);
      let defaultScope = !current || !current.boardIds.length;
      if (op.op === "update_sla_policy" && op.set.definition !== undefined) {
        const named = (obj(obj(op.set.definition).match).boards as unknown[] | undefined) ?? [];
        for (const id of await boardsNamed(r, named)) ids.add(id);
        if (!named.length) defaultScope = true;
      }
      return { boardIds: [...ids], defaultScope };
    }
    case "create_recurrence_rule": {
      const d = obj(op.definition);
      return { boardIds: await boardsNamed(r, [d.board, obj(d.create).board]), defaultScope: false };
    }
    case "archive_recurrence_rule": case "restore_recurrence_rule": {
      try {
        const x = await ruleByKey(tx, r, ws, op.key);
        return { boardIds: [x.board_id, ...(x.create_board ? [x.create_board] : [])], defaultScope: false };
      } catch { return { boardIds: [], defaultScope: true }; }
    }
  }
}

export interface CfgOpContext {
  tx: Tx; workspaceId: Id; system: Actor; proposer: Actor;
  /** The approving human. */
  defaultOwnerId: Id | null;
}

async function bump(tx: Tx, ws: Id): Promise<void> {
  await tx.execute(sql`SELECT id FROM workspace WHERE id = ${ws} FOR NO KEY UPDATE`);
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${ws}`);
}

/** A hidden field is answered as a missing one, so whether a clock runs never says what the field holds. */
function refuseHiddenFields(r: Resolver, defs: ObjectTypeDef, raw: unknown): void {
  const d = obj(raw);
  const live = defs.fields.filter((f) => !f.archivedAt);
  const status = typeof d.statusField === "string" ? d.statusField : undefined;
  // As resolveDefinition: no status field named means the type's main status.
  const s = status === undefined ? rolesOf(defs).status ?? live.find((f) => f.type === "status") : live.find((f) => f.type === "status" && f.key === status);
  if (s && r.hidesField(s.id)) throw invalid(status ? `${defs.name} has no status field "${status}".` : `${defs.name} has no status field.`, { field: "statusField" });
  const fields = obj(d.match).fields;
  for (const m of Array.isArray(fields) ? fields : []) {
    const k = obj(m).field;
    const f = live.find((x) => x.key === k);
    if (f && r.hidesField(f.id)) throw invalid(`"${String(k)}" isn't a field of ${defs.name}.`, { field: "match" });
  }
  const mb = obj(obj(d.response).metBy);
  const f = mb.kind === "assigned" ? live.find((x) => x.key === mb.field) : undefined;
  if (f && r.hidesField(f.id)) throw invalid(`"${String(mb.field)}" isn't a person field of ${defs.name}.`, { field: "response" });
}

/** Board keys are resolved as the proposer sees them. */
async function slaInput(r: Resolver, raw: unknown): Promise<PolicyInputT> {
  const d = { ...obj(raw) } as Record<string, unknown>;
  const match = { ...obj(d.match) } as Record<string, unknown>;
  const boards = Array.isArray(match.boards) ? match.boards : [];
  const ids: Id[] = [];
  for (const k of boards) {
    if (typeof k !== "string") throw invalid("Boards are named by key.");
    ids.push((await r.board(k)).id);
  }
  // Without boards the policy matches every NON-private board of its type: an admin never changes how a
  // private board behaves.
  d.match = ids.length ? { ...match, boards: ids, nonPrivateOnly: undefined } : { ...match, boards: undefined, nonPrivateOnly: true };
  return d as PolicyInputT;
}

async function calendarUsers(tx: Tx, r: Resolver, calendarId: Id): Promise<string[]> {
  const users = await rows<{ what: string; definition: unknown; board_id: Id | null; create_board: string | null }>(tx, sql`
    SELECT 'SLA policy ' || p.name AS what, v.definition, NULL::uuid AS board_id, NULL::text AS create_board
    FROM sla_policy p JOIN sla_policy_version v ON v.policy_id = p.id AND v.version = p.current_version
    WHERE v.calendar_id = ${calendarId} AND p.archived_at IS NULL
    UNION ALL
    SELECT 'recurrence ' || name, NULL, board_id, create_spec->>'board' FROM recurrence_rule WHERE calendar_id = ${calendarId} AND active`);
  const named: string[] = [];
  let hiddenCount = 0;
  for (const u of users) {
    const boards = u.definition ? StoredDefinition.parse(u.definition).match.boardIds ?? []
      : [u.board_id!, ...(u.create_board && isUuid(u.create_board) ? [u.create_board] : [])];
    if (boards.some((b) => r.hides(b))) hiddenCount++;
    else named.push(u.what);
  }
  if (hiddenCount) named.push(`${hiddenCount} more on ${hiddenCount === 1 ? "a board" : "boards"} you can't see`);
  return named;
}

export async function applyCfgOp(o: CfgOpContext, r: Resolver, op: CfgOp): Promise<void> {
  const { tx, workspaceId: ws, system: sys } = o;
  await bump(tx, ws);
  switch (op.op) {
    case "create_calendar": {
      await createCalendar(tx, sys, { key: op.key, name: op.name, isDefault: op.isDefault, ...(obj(op.definition) as CalendarInputT) });
      return;
    }
    case "update_calendar": {
      const c = await calendarByKey(tx, ws, op.key);
      if (op.set.definition !== undefined) await reviseCalendar(tx, sys, { calendarId: c.id, ...(obj(op.set.definition) as CalendarInputT) });
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE business_calendar SET name = ${op.set.name} WHERE id = ${c.id}`);
      if (op.set.isDefault === true && !c.is_default) {
        await tx.execute(sql`UPDATE business_calendar SET is_default = false WHERE workspace_id = ${ws} AND is_default`);
        await tx.execute(sql`UPDATE business_calendar SET is_default = true WHERE id = ${c.id}`);
        await calendarChanged(tx, ws, null, true, await currentCalendarVersionId(tx, ws, null));
      } else if (op.set.isDefault === false && c.is_default) {
        await tx.execute(sql`UPDATE business_calendar SET is_default = false WHERE id = ${c.id}`);
        await calendarChanged(tx, ws, null, true, null);
      }
      return;
    }
    case "archive_calendar":
    case "restore_calendar": {
      const c = await calendarByKey(tx, ws, op.key, { archived: true });
      const archive = op.op === "archive_calendar";
      if (c.archived === archive) throw invalid(`${c.name} is already ${archive ? "archived" : "active"}.`);
      if (archive) {
        const users = await calendarUsers(tx, r, c.id);
        if (users.length) throw invalid(`${c.name} is still used by ${users.slice(0, 5).join(", ")}. Change those first.`, { code: "dependent_config" });
      } else if (c.is_default && (await one(tx, sql`SELECT 1 FROM business_calendar WHERE workspace_id = ${ws} AND is_default AND archived_at IS NULL`))) {
        // Another calendar became the default meanwhile: this one comes back as a plain calendar.
        await tx.execute(sql`UPDATE business_calendar SET is_default = false WHERE id = ${c.id}`);
      }
      await tx.execute(sql`UPDATE business_calendar SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${c.id}`);
      if (c.is_default) await calendarChanged(tx, ws, null, true, await currentCalendarVersionId(tx, ws, null));
      return;
    }
    case "create_sla_policy": {
      const defs = await r.type(op.objectType);
      refuseHiddenFields(r, defs, op.definition);
      await createSlaPolicy(tx, sys, { key: op.key, name: op.name, objectType: defs.id, rank: op.rank, ...(await slaInput(r, op.definition)) });
      return;
    }
    case "update_sla_policy": {
      const p = await slaPolicyByKey(tx, r, ws, op.key);
      if (op.set.definition !== undefined) {
        refuseHiddenFields(r, await loadTypeDefs(tx, p.object_type_id), op.set.definition);
        await reviseSlaPolicy(tx, sys, { policyId: p.id, ...(await slaInput(r, op.set.definition)) });
      }
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE sla_policy SET name = ${op.set.name} WHERE id = ${p.id}`);
      if (op.set.rank !== undefined) await tx.execute(sql`UPDATE sla_policy SET rank = ${op.set.rank} WHERE id = ${p.id}`);
      return;
    }
    case "archive_sla_policy": {
      const p = await slaPolicyByKey(tx, r, ws, op.key);
      await archiveSlaPolicy(tx, sys, p.id);
      return;
    }
    case "restore_sla_policy": {
      const p = await slaPolicyByKey(tx, r, ws, op.key, { archived: true });
      if (!p.archived) throw invalid(`${p.name} is already active.`);
      await tx.execute(sql`UPDATE sla_policy SET archived_at = NULL WHERE id = ${p.id}`);
      return;
    }
    case "create_recurrence_rule": {
      if (await one(tx, sql`SELECT 1 FROM recurrence_rule WHERE workspace_id = ${ws} AND key = ${op.key}`)) throw invalid(`There's already a recurrence rule "${op.key}".`);
      const d = { ...obj(op.definition) } as Record<string, unknown>;
      if (typeof d.board !== "string") throw invalid("Say which board the rule belongs to.", { field: "board" });
      d.board = (await r.board(d.board)).id;
      if (d.create !== undefined) {
        const c = { ...obj(d.create) };
        if (typeof c.board !== "string") throw invalid("Say which board the generated records go on.", { field: "create.board" });
        c.board = (await r.board(c.board)).id;
        d.create = c;
      }
      if (typeof d.sourceRecordId === "string") {
        const scope = await loadAccessScope(tx, o.proposer);
        if (!(await readableRecordRefs(tx, scope, [d.sourceRecordId])).has(d.sourceRecordId)) throw unknown("record", d.sourceRecordId);
      }
      // The rule runs with a person's authority, re-checked at every occurrence: the proposer when that's a
      // member, else the human who approves it.
      const runAsId = o.proposer.principal.kind === "member" ? o.proposer.principal.id : o.defaultOwnerId;
      if (!runAsId) throw invalid("A person has to approve this rule: it runs with their permissions.");
      const runAs = runAsId === o.proposer.principal.id ? o.proposer : await loadActor(tx, runAsId, { channel: "ui" });
      await insertRecurrenceRule(tx, runAs, d as RuleInputT, new Date(), { key: op.key });
      return;
    }
    case "archive_recurrence_rule":
    case "restore_recurrence_rule": {
      const x = await ruleByKey(tx, r, ws, op.key);
      const archive = op.op === "archive_recurrence_rule";
      if (x.active !== archive) throw invalid(`That rule is already ${archive ? "archived" : "active"}.`);
      if (archive) await tx.execute(sql`UPDATE recurrence_rule SET active = false, version = version + 1, updated_at = now() WHERE id = ${x.id}`);
      else await resumeRecurrenceRule(tx, x.id);
      return;
    }
  }
}
