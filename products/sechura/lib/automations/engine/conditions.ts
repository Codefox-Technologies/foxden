import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { recordReadPredicate } from "@/lib/access/predicate";
import { readableCard } from "@/lib/core/card/access";
import { ident } from "@/lib/core/ddl/manager";
import type { Condition, Value } from "@/lib/core/query/ast";
import { compileCondition } from "@/lib/core/query/compile";
import { compileContextFor } from "@/lib/core/query/list";
import type { FieldDef, Id, ObjectTypeDef, PrincipalKind } from "@/lib/core/types";
import type { ActorKind } from "../contract";
import { one, rows, type Tx } from "@/lib/db/tx";
import type { TriggerEvent } from "../contract";

/**
 * State predicates run against the record's CURRENT row, as the automation's service principal: a linked
 * record it can't read is absent, and a computed value with a hidden source reads as missing. Event
 * predicates (`changed`, `changed_to`, `changed_from`, `actor_is`) are decided from the event's stored
 * history and replaced by true / false before compiling.
 */
export interface EventFacts {
  actorKind: ActorKind | null;
  /** Field keys the event changed. */
  changedKeys: Set<string>;
  /** field id → stored before / after. */
  changes: Map<Id, { before: unknown; after: unknown }>;
  /** Status fields the event moved: stage keys. */
  stageChanges: Array<{ field: string; from: string | null; to: string | null }>;
}

export async function eventFacts(tx: Tx, e: TriggerEvent, defs: ObjectTypeDef | null, actorKind: string): Promise<EventFacts> {
  const facts: EventFacts = { actorKind: actorKind as ActorKind, changedKeys: new Set(), changes: new Map(), stageChanges: [] };
  if (!("recordEventId" in e) || !defs) return facts;
  const ev = await one<{ principal_kind: string }>(tx, sql`SELECT principal_kind FROM record_event WHERE id = ${e.recordEventId}`);
  if (ev) facts.actorKind = ev.principal_kind as PrincipalKind;
  const fields = await rows<{ field_id: Id; before: unknown; after: unknown }>(tx, sql`
    SELECT field_id, before, after FROM record_event_field WHERE event_id = ${e.recordEventId} AND field_id IS NOT NULL`);
  for (const f of fields) {
    const def = defs.fields.find((x) => x.id === f.field_id);
    if (!def) continue;
    facts.changedKeys.add(def.key);
    facts.changes.set(def.id, { before: f.before, after: f.after });
    if (def.type === "status") {
      const key = (id: unknown) => (typeof id === "string" ? defs.stages.get(def.id)?.find((s) => s.id === id)?.key ?? null : null);
      facts.stageChanges.push({ field: def.key, from: key(f.before), to: key(f.after) });
    }
  }
  return facts;
}

/** A condition value in stored form for `field` (stage key → id, choice label → id). */
export function storedValue(defs: ObjectTypeDef, f: FieldDef, v: Value): unknown {
  if (typeof v !== "string") return v;
  if (f.type === "status") return defs.stages.get(f.id)?.find((s) => s.key === v || s.id === v)?.id ?? v;
  if (f.options.choices) return f.options.choices.find((c) => c.id === v || c.label === v)?.id ?? v;
  return v;
}

function sameStored(a: unknown, b: unknown): boolean {
  if (Array.isArray(a)) return a.some((x) => sameStored(x, b));
  // An empty value is no number (Number(null) is 0): empty matches only empty.
  if (a === null || a === undefined || b === null || b === undefined) return (a ?? null) === (b ?? null);
  if (typeof a === "number" || typeof b === "number") return Number(a) === Number(b);
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** Replaces event leaves with constants (`{all: []}` is true, `{any: []}` false). */
export function resolveEventLeaves(c: Condition, defs: ObjectTypeDef, facts: EventFacts): Condition {
  const T: Condition = { all: [] };
  const F: Condition = { any: [] };
  const walk = (x: Condition): Condition => {
    if ("all" in x) return { all: x.all.map(walk) };
    if ("any" in x) return { any: x.any.map(walk) };
    if ("not" in x) return { not: walk(x.not) };
    if (!("event" in x)) return x;
    if (x.event === "actor_is") return facts.actorKind && x.kinds.includes(facts.actorKind) ? T : F;
    const f = defs.fields.find((d) => d.key === x.field);
    if (!f) return F;
    if (x.event === "changed") return facts.changedKeys.has(f.key) ? T : F;
    const ch = facts.changes.get(f.id);
    if (!ch) return F;
    const want = storedValue(defs, f, x.value as Value);
    const side = x.event === "changed_to" ? ch.after : ch.before;
    return sameStored(side, want) ? T : F;
  };
  return walk(c);
}

/**
 * As `actor` sees it. A record the actor can't read throws `not_found`, which dispatch treats as "doesn't
 * apply".
 */
export async function conditionHolds(tx: Tx, actor: Actor, defs: ObjectTypeDef, recordId: Id, cond: Condition, facts: EventFacts): Promise<boolean> {
  const { scope } = await readableCard(tx, actor, recordId);
  const resolved = resolveEventLeaves(cond, defs, facts);
  const cc = { ...(await compileContextFor(tx, scope, defs)), context: "event" as const };
  const compiled = compileCondition(cc, resolved, "r");
  const r = await one<{ ok: boolean | null }>(tx, sql`
    SELECT ${compiled} AS ok FROM ${ident(defs.tableName)} r WHERE r.id = ${recordId} AND ${recordReadPredicate(scope, defs, "r")}`);
  return r?.ok === true;
}

/** Only those the actor can read, in the given order. */
export async function filterRecords(tx: Tx, actor: Actor, defs: ObjectTypeDef, ids: Id[], cond: Condition | undefined): Promise<Id[]> {
  if (!ids.length) return [];
  const scope = await loadAccessScope(tx, actor);
  const cc = { ...(await compileContextFor(tx, scope, defs)), context: "event" as const };
  const where = cond ? compileCondition(cc, cond, "r") : sql`true`;
  const r = await rows<{ id: Id }>(tx, sql`
    SELECT r.id FROM ${ident(defs.tableName)} r
    WHERE r.id = ANY(ARRAY[${sql.join(ids.map((i) => sql`${i}`), sql`, `)}]::uuid[]) AND r.archived_at IS NULL
      AND ${recordReadPredicate(scope, defs, "r")} AND ${where}`);
  const ok = new Set(r.map((x) => x.id));
  return ids.filter((i) => ok.has(i));
}
