import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import type { Resolver } from "@/lib/changesets/execute";
import { ACCESS_RULE_OPS, ROLE_BUNDLE_OPS, type ConfigOp, type OpOf } from "@/lib/changesets/ops";
import { loadTypeDefs } from "@/lib/core/defs";
import { DomainError } from "@/lib/core/errors";
import type { Condition } from "@/lib/core/query/ast";
import { compileCondition, validateCondition } from "@/lib/core/query/compile";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { BUNDLE_CAPABILITIES } from "../capabilities";
import { fieldsReadBy } from "./decide";
import { WRITE_ACTIONS, type RuleAction, type Subject } from "./model";

/**
 * Access rules as change-set operations. A bundle's members and capabilities are role grants no machine
 * may propose (classify.ts). The appliers validate everything a rule will be evaluated with, so a stored
 * rule always compiles; one that stops compiling later fails closed and is named by check.ts.
 */

export type AccessOp =
  | OpOf<"create_record_rule"> | OpOf<"create_field_rule"> | OpOf<"update_access_rule"> | OpOf<"archive_access_rule"> | OpOf<"restore_access_rule">
  | OpOf<"create_role_bundle"> | OpOf<"update_role_bundle"> | OpOf<"archive_role_bundle"> | OpOf<"restore_role_bundle">;

const OPS = new Set<string>([...ACCESS_RULE_OPS, ...ROLE_BUNDLE_OPS]);
export const isAccessOp = (op: ConfigOp): op is AccessOp => OPS.has(op.op);

export interface AccessOpContext { tx: Tx; workspaceId: Id; system: Actor; proposer: Actor }

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);
const unknown = (what: string, key: string) => new DomainError("validation", `There's no ${what} "${key}".`, { code: "unknown_reference" });
const uuids = (ids: Id[]) => sql`ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]`;
const texts = (xs: string[]) => (xs.length ? sql`ARRAY[${sql.join(xs.map((x) => sql`${x}`), sql`, `)}]::text[]` : sql`'{}'::text[]`);

async function bump(tx: Tx, ws: Id): Promise<void> {
  await tx.execute(sql`SELECT id FROM workspace WHERE id = ${ws} FOR NO KEY UPDATE`);
  await tx.execute(sql`UPDATE workspace SET config_revision = config_revision + 1 WHERE id = ${ws}`);
}

export interface RuleRecord {
  id: Id; key: string; kind: "record" | "field"; object_type_id: Id; board_id: Id | null; field_id: Id | null;
  actions: string[]; condition: Condition | null; effect: string | null; applies_to: string[] | null; except_subjects: string[];
  description: string | null; archived: boolean;
}

/** A rule by key, as the proposer may see it: one on a board they can't read is "unknown", like a missing one. */
export async function ruleByKey(tx: Tx, r: Resolver, ws: Id, key: string, opts: { archived?: boolean } = {}): Promise<RuleRecord> {
  const x = await one<RuleRecord>(tx, sql`
    SELECT id, key, kind, object_type_id, board_id, field_id, actions, condition, effect, applies_to, except_subjects, description,
           archived_at IS NOT NULL AS archived
    FROM access_rule WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!x || (x.archived && !opts.archived) || (x.board_id && r.hides(x.board_id))) throw unknown("access rule", key);
  // A rule about a field hidden from the proposer is theirs neither to see nor to change.
  if (x.kind === "field" ? r.hidesField(x.field_id) : x.condition && readsHidden(r, x.condition, await loadTypeDefs(tx, x.object_type_id))) throw unknown("access rule", key);
  return x;
}

/** The first field a condition reads that a field rule hides from the proposer, or null. */
function hiddenRead(r: Resolver, c: Condition, defs: ObjectTypeDef): string | null {
  for (const f of fieldsReadBy(c, defs, (id) => (id === defs.id ? defs : undefined))) {
    if (r.hidesField(f.id)) return f.defs.fields.find((x) => x.id === f.id)?.key ?? "?";
  }
  return null;
}
const readsHidden = (r: Resolver, c: Condition, defs: ObjectTypeDef): boolean => hiddenRead(r, c, defs) !== null;

async function bundleByKey(tx: Tx, ws: Id, key: string, opts: { archived?: boolean } = {}): Promise<{ id: Id; archived: boolean }> {
  const b = await one<{ id: Id; archived: boolean }>(tx, sql`
    SELECT id, archived_at IS NOT NULL AS archived FROM role_bundle WHERE workspace_id = ${ws} AND key = ${key}`);
  if (!b || (b.archived && !opts.archived)) throw unknown("role bundle", key);
  return b;
}

const ROLE_SUBJECTS: Record<string, Subject> = { admins: "role:admin", members: "role:member", guests: "kind:guest", agents: "kind:agent" };

async function subjectsIn(tx: Tx, ws: Id, refs: readonly string[]): Promise<Subject[]> {
  const out: Subject[] = [];
  for (const ref of refs) {
    const s = ROLE_SUBJECTS[ref] ?? `bundle:${(await bundleByKey(tx, ws, ref.slice(7))).id}` as Subject;
    if (!out.includes(s)) out.push(s);
  }
  return out;
}

/** Stored subjects → the names an op uses (admins, members, guests, agents, bundle:<key>). */
export async function subjectRefs(tx: Tx, subjects: readonly string[]): Promise<string[]> {
  const names = Object.fromEntries(Object.entries(ROLE_SUBJECTS).map(([k, v]) => [v, k]));
  const ids = subjects.filter((s) => s.startsWith("bundle:")).map((s) => s.slice(7)).filter(isUuid);
  const keys = new Map(ids.length ? (await rows<{ id: Id; key: string }>(tx, sql`SELECT id, key FROM role_bundle WHERE id = ANY(${uuids(ids)})`)).map((b) => [b.id, b.key]) : []);
  return subjects.map((s) => names[s] ?? `bundle:${keys.get(s.slice(7)) ?? s.slice(7)}`);
}

/** Board keys in `board` comparisons become ids, so a stored rule never depends on who reads it. */
async function boardIdsIn(c: unknown, r: Resolver): Promise<unknown> {
  if (!c || typeof c !== "object") return c;
  const o = c as Record<string, unknown>;
  if (Array.isArray(o.all)) return { ...o, all: await Promise.all(o.all.map((x) => boardIdsIn(x, r))) };
  if (Array.isArray(o.any)) return { ...o, any: await Promise.all(o.any.map((x) => boardIdsIn(x, r))) };
  if ("not" in o) return { ...o, not: await boardIdsIn(o.not, r) };
  const left = o.left as { attr?: string } | undefined;
  if (left?.attr !== "board" || !("right" in o)) return o;
  const one1 = async (v: unknown) => (typeof v === "string" && !isUuid(v) ? (await r.board(v)).id : v);
  return { ...o, right: Array.isArray(o.right) ? await Promise.all(o.right.map(one1)) : await one1(o.right) };
}

async function storedCondition(c: AccessOpContext, r: Resolver, defs: ObjectTypeDef, raw: unknown): Promise<Condition> {
  const lookup = (id: Id) => (id === defs.id ? defs : undefined);
  const stored = validateCondition(await boardIdsIn(raw, r), defs, "access", lookup);
  // A rule its author can't see the field of would answer, record by record, what that field holds: unknown
  // to them, as everywhere.
  const hidden = hiddenRead(r, stored, defs);
  if (hidden) throw invalid(`"${hidden}" isn't a field of ${defs.name}.`);
  // The bindings too: `me` on a date field, `my_teams` without `in` are refused now, not at every read.
  const scope = await loadAccessScope(c.tx, c.system);
  compileCondition({ defs, scope, lookup, context: "access", env: { me: c.system.principal.id, myTeams: [], today: "2000-01-01", now: new Date(0), timezone: "UTC" } }, stored, "acc_check");
  return stored;
}

function actionsIn(list: readonly string[]): RuleAction[] {
  const out = new Set<RuleAction>();
  for (const a of list) {
    if (a === "write") for (const w of WRITE_ACTIONS) out.add(w);
    else out.add(a as RuleAction);
  }
  return [...out];
}

async function typeBoardIds(tx: Tx, typeId: Id): Promise<Id[]> {
  return (await rows<{ id: Id }>(tx, sql`SELECT id FROM board WHERE object_type_id = ${typeId} ORDER BY id`)).map((b) => b.id);
}

/**
 * The boards a rule op reaches: each private one's owner approves, an admin for the rest and for a type
 * with no board yet. A rule on a type, and every field rule, reaches every board of the type. Role bundles
 * name no board: an admin.
 */
export async function accessReach(tx: Tx, r: Resolver, ws: Id, op: AccessOp): Promise<{ boardIds: Id[]; defaultScope: boolean }> {
  const typeOf = async (key: string) => { try { return (await r.type(key, { archived: true })).id; } catch { return null; } };
  switch (op.op) {
    case "create_record_rule": case "create_field_rule": {
      if (op.op === "create_record_rule" && op.board) {
        try { return { boardIds: [(await r.board(op.board)).id], defaultScope: false }; } catch { return { boardIds: [], defaultScope: true }; }
      }
      const t = await typeOf(op.objectType);
      const ids = t ? await typeBoardIds(tx, t) : [];
      return { boardIds: ids, defaultScope: !ids.length };
    }
    case "update_access_rule": case "archive_access_rule": case "restore_access_rule": {
      let x: RuleRecord;
      try { x = await ruleByKey(tx, r, ws, op.key, { archived: true }); } catch { return { boardIds: [], defaultScope: true }; }
      const ids = new Set(x.board_id ? [x.board_id] : await typeBoardIds(tx, x.object_type_id));
      if (op.op === "update_access_rule" && op.set.board !== undefined) {
        if (op.set.board === null) for (const b of await typeBoardIds(tx, x.object_type_id)) ids.add(b);
        else { try { ids.add((await r.board(op.set.board)).id); } catch { /* refused by the preview run */ } }
      }
      return { boardIds: [...ids], defaultScope: !ids.size };
    }
    default:
      return { boardIds: [], defaultScope: true };
  }
}

async function boardOfType(r: Resolver, key: string, defs: ObjectTypeDef): Promise<Id> {
  const b = await r.board(key);
  if (b.objectTypeId !== defs.id) throw invalid(`Board ${key} doesn't hold ${defs.name} records.`);
  return b.id;
}

/**
 * Staff only: a client sharing the address is never matched. Someone suspended can't be added, but stays
 * in the bundle they are already in, limits and all.
 */
async function membersIn(tx: Tx, ws: Id, refs: readonly string[], bundleId: Id | null = null): Promise<Id[]> {
  const out: Id[] = [];
  for (const ref of refs) {
    const p = await one<{ id: Id; kind: string }>(tx, sql`
      SELECT id, kind FROM principal p WHERE workspace_id = ${ws} AND kind <> 'client'
        AND (deactivated_at IS NULL OR EXISTS (SELECT 1 FROM role_bundle_member m WHERE m.bundle_id = ${bundleId}::uuid AND m.principal_id = p.id))
        AND (email = ${ref.toLowerCase()} OR id::text = ${ref.toLowerCase()})
      ORDER BY deactivated_at IS NOT NULL LIMIT 1`);
    if (!p) throw unknown("person", ref);
    if (p.kind !== "member") throw invalid(`${ref} isn't a member of the organisation: only members can be in a role bundle.`);
    if (!out.includes(p.id)) out.push(p.id);
  }
  return out;
}

async function setMembers(tx: Tx, bundleId: Id, ids: Id[]): Promise<void> {
  await tx.execute(sql`DELETE FROM role_bundle_member WHERE bundle_id = ${bundleId}`);
  if (ids.length) await tx.execute(sql`
    INSERT INTO role_bundle_member (bundle_id, principal_id) SELECT ${bundleId}::uuid, p FROM unnest(${uuids(ids)}) AS p`);
}

/**
 * Run after every bundle change, in its transaction, so a capability check (synchronous, from the
 * principal row) never sees a stale narrowing. NULL when no live bundle narrows.
 */
export async function syncBundleCapabilities(tx: Tx, ws: Id): Promise<void> {
  const narrowing = sql`role_bundle_member m JOIN role_bundle b ON b.id = m.bundle_id
    WHERE m.principal_id = p2.id AND b.archived_at IS NULL AND b.capabilities IS NOT NULL`;
  await tx.execute(sql`
    UPDATE principal p SET bundle_capabilities = n.caps
    FROM (
      SELECT p2.id, CASE WHEN EXISTS (SELECT 1 FROM ${narrowing}) THEN ARRAY(
        SELECT u.c FROM unnest(${texts([...BUNDLE_CAPABILITIES])}) WITH ORDINALITY AS u(c, i)
        WHERE NOT EXISTS (SELECT 1 FROM ${narrowing} AND NOT (u.c = ANY(b.capabilities))) ORDER BY u.i) END AS caps
      FROM principal p2 WHERE p2.workspace_id = ${ws}
    ) n
    WHERE n.id = p.id AND p.bundle_capabilities IS DISTINCT FROM n.caps`);
}

async function keyFree(tx: Tx, table: "access_rule" | "role_bundle", ws: Id, key: string, what: string): Promise<void> {
  if (await one(tx, sql`SELECT 1 FROM ${sql.identifier(table)} WHERE workspace_id = ${ws} AND key = ${key}`))
    throw invalid(`There's already a ${what} "${key}".`);
}

export async function applyAccessOp(c: AccessOpContext, r: Resolver, op: AccessOp): Promise<void> {
  const { tx, workspaceId: ws } = c;
  await bump(tx, ws);
  switch (op.op) {
    case "create_record_rule": {
      const defs = await r.type(op.objectType);
      await keyFree(tx, "access_rule", ws, op.key, "rule");
      const boardId = op.board ? await boardOfType(r, op.board, defs) : null;
      const condition = await storedCondition(c, r, defs, op.condition);
      const applies = op.appliesTo === undefined || op.appliesTo === "everyone" ? null : await subjectsIn(tx, ws, op.appliesTo);
      await tx.execute(sql`
        INSERT INTO access_rule (id, workspace_id, key, kind, object_type_id, board_id, actions, condition, applies_to, except_subjects, description)
        VALUES (${newId()}, ${ws}, ${op.key}, 'record', ${defs.id}, ${boardId}, ${texts(actionsIn(op.actions))}, ${JSON.stringify(condition)}::jsonb,
                ${applies ? texts(applies) : null}, ${texts(await subjectsIn(tx, ws, op.except ?? []))}, ${op.description ?? null})`);
      return;
    }
    case "create_field_rule": {
      const { defs, field } = await r.field(op.objectType, op.field);
      await keyFree(tx, "access_rule", ws, op.key, "rule");
      const applies = op.appliesTo === undefined || op.appliesTo === "everyone" ? null : await subjectsIn(tx, ws, op.appliesTo);
      await tx.execute(sql`
        INSERT INTO access_rule (id, workspace_id, key, kind, object_type_id, field_id, effect, applies_to, except_subjects, description)
        VALUES (${newId()}, ${ws}, ${op.key}, 'field', ${defs.id}, ${field.id}, ${op.access},
                ${applies ? texts(applies) : null}, ${texts(await subjectsIn(tx, ws, op.except ?? []))}, ${op.description ?? null})`);
      return;
    }
    case "update_access_rule": {
      const x = await ruleByKey(tx, r, ws, op.key);
      const s = op.set;
      const defs = await loadTypeDefs(tx, x.object_type_id);
      if (x.kind === "field" && (s.board !== undefined || s.actions !== undefined || s.condition !== undefined))
        throw invalid(`${op.key} is a field rule: it has no board, actions or condition.`);
      if (x.kind === "record" && s.access !== undefined) throw invalid(`${op.key} is a record rule: it has no field access.`);
      const sets = [sql`updated_at = now()`];
      if (s.board !== undefined) sets.push(sql`board_id = ${s.board === null ? null : await boardOfType(r, s.board, defs)}`);
      if (s.actions !== undefined) sets.push(sql`actions = ${texts(actionsIn(s.actions))}`);
      if (s.condition !== undefined) sets.push(sql`condition = ${JSON.stringify(await storedCondition(c, r, defs, s.condition))}::jsonb`);
      if (s.access !== undefined) sets.push(sql`effect = ${s.access}`);
      if (s.appliesTo !== undefined) {
        const applies = s.appliesTo === "everyone" ? null : await subjectsIn(tx, ws, s.appliesTo);
        sets.push(sql`applies_to = ${applies ? texts(applies) : null}`);
      }
      if (s.except !== undefined) sets.push(sql`except_subjects = ${texts(await subjectsIn(tx, ws, s.except))}`);
      if (s.description !== undefined) sets.push(sql`description = ${s.description}`);
      await tx.execute(sql`UPDATE access_rule SET ${sql.join(sets, sql`, `)} WHERE id = ${x.id}`);
      return;
    }
    case "archive_access_rule": case "restore_access_rule": {
      const archive = op.op === "archive_access_rule";
      const x = await ruleByKey(tx, r, ws, op.key, { archived: true });
      if (x.archived === archive) throw invalid(`Rule ${op.key} is already ${archive ? "archived" : "active"}.`);
      if (!archive) {
        // A rule comes back only if it still makes sense: its field live, its condition valid.
        const defs = await loadTypeDefs(tx, x.object_type_id);
        if (x.kind === "field" && !defs.fields.some((f) => f.id === x.field_id && !f.archivedAt)) throw invalid(`Rule ${op.key}'s field is archived. Restore the field first.`);
        if (x.kind === "record") await storedCondition(c, r, defs, x.condition);
      }
      await tx.execute(sql`UPDATE access_rule SET archived_at = ${archive ? sql`now()` : sql`NULL`}, updated_at = now() WHERE id = ${x.id}`);
      return;
    }
    case "create_role_bundle": {
      await keyFree(tx, "role_bundle", ws, op.key, "role bundle");
      const id = newId();
      await tx.execute(sql`
        INSERT INTO role_bundle (id, workspace_id, key, name, capabilities)
        VALUES (${id}, ${ws}, ${op.key}, ${op.name}, ${op.capabilities ? texts(op.capabilities) : null})`);
      if (op.members) await setMembers(tx, id, await membersIn(tx, ws, op.members));
      return syncBundleCapabilities(tx, ws);
    }
    case "update_role_bundle": {
      const b = await bundleByKey(tx, ws, op.key);
      if (op.set.name !== undefined) await tx.execute(sql`UPDATE role_bundle SET name = ${op.set.name} WHERE id = ${b.id}`);
      if (op.set.capabilities !== undefined) await tx.execute(sql`UPDATE role_bundle SET capabilities = ${op.set.capabilities ? texts(op.set.capabilities) : null} WHERE id = ${b.id}`);
      if (op.set.members !== undefined) await setMembers(tx, b.id, await membersIn(tx, ws, op.set.members, b.id));
      return syncBundleCapabilities(tx, ws);
    }
    case "archive_role_bundle": case "restore_role_bundle": {
      const archive = op.op === "archive_role_bundle";
      const b = await bundleByKey(tx, ws, op.key, { archived: true });
      if (b.archived === archive) throw invalid(`Role bundle ${op.key} is already ${archive ? "archived" : "active"}.`);
      await tx.execute(sql`UPDATE role_bundle SET archived_at = ${archive ? sql`now()` : sql`NULL`} WHERE id = ${b.id}`);
      return syncBundleCapabilities(tx, ws);
    }
  }
}
