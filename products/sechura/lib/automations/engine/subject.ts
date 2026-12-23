import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { readableCard } from "@/lib/core/card/access";
import { maskComputed } from "@/lib/core/computed/sources";
import { notFound } from "@/lib/core/errors";
import type { Id, ObjectTypeDef } from "@/lib/core/types";
import { one, rows, type Tx } from "@/lib/db/tx";
import { CLIENT_ACCOUNT, clientAccountKeys } from "@/lib/clients/accounts";

/**
 * Always AS the automation's service principal: a record it can't read is `not_found` (the action fails),
 * and a computed value with a source it can't read is masked to null.
 */
export interface SubjectRecord {
  defs: ObjectTypeDef;
  object: Record<string, unknown>;
  display: Map<string, string>;
}

export async function readRecordAs(tx: Tx, actor: Actor, recordId: Id): Promise<SubjectRecord> {
  const { scope, defs, rec } = await readableCard(tx, actor, recordId);
  await maskComputed(tx, scope, defs, [rec]);
  const r = rec.row;
  const object: Record<string, unknown> = {
    id: r.id, title: r.title, number: r.number, display_id: r.displayId, board: r.boardId, ...r.values,
    [CLIENT_ACCOUNT]: r.clientAccountId ? (await clientAccountKeys(tx, [r.clientAccountId])).get(r.clientAccountId)?.key ?? null : null,
  };
  const display = new Map<string, string>();
  for (const f of defs.fields) {
    const v = r.values[f.key];
    if (v === null || v === undefined) continue;
    if (f.type === "status") {
      const s = defs.stages.get(f.id)?.find((x) => x.key === v);
      if (s) display.set(f.key, s.label);
    } else if (f.options.choices) {
      const label = (id: unknown) => f.options.choices!.find((c) => c.id === id)?.label ?? String(id);
      display.set(f.key, Array.isArray(v) ? v.map(label).join(", ") : label(v));
    }
  }
  return { defs, object, display };
}

export async function readRowAs(tx: Tx, actor: Actor, kind: "time_entry" | "booking", id: Id): Promise<Record<string, unknown>> {
  const head = await one<{ record_id: Id }>(tx, kind === "time_entry"
    ? sql`SELECT record_id FROM time_entry WHERE id = ${id} AND deleted_at IS NULL`
    : sql`SELECT record_id FROM booking WHERE id = ${id} AND cancelled_at IS NULL`);
  if (!head) throw notFound(kind === "time_entry" ? "time entry" : "booking");
  await readableCard(tx, actor, head.record_id); // a row is readable iff its record is
  const [row] = await systemRows(tx, kind, { ids: [id] });
  if (!row) throw notFound();
  return row;
}

/**
 * Completed time entries and uncancelled bookings, oldest first. Callers check the record's readability
 * first.
 */
export async function systemRows(tx: Tx, kind: "time_entry" | "booking", by: { recordId?: Id; ids?: Id[] }, limit = 10_000): Promise<Array<Record<string, unknown>>> {
  const where = by.recordId
    ? sql`record_id = ${by.recordId}`
    : sql`id = ANY(ARRAY[${sql.join((by.ids ?? []).map((i) => sql`${i}`), sql`, `)}]::uuid[])`;
  if (kind === "time_entry") {
    const r = await rows<Record<string, unknown>>(tx, sql`
      SELECT id, record_id, principal_id, source, started_at::text, ended_at::text, duration_s, note, billable
      FROM time_entry WHERE ${where} AND deleted_at IS NULL AND duration_s IS NOT NULL
      ORDER BY started_at, id LIMIT ${limit}`);
    return r.map((x) => ({
      id: x.id, record: x.record_id, principal: x.principal_id, source: x.source,
      started_at: new Date(String(x.started_at)).toISOString(), ended_at: x.ended_at ? new Date(String(x.ended_at)).toISOString() : null,
      duration_s: Number(x.duration_s), minutes: Math.round(Number(x.duration_s) / 60),
      // Hours to two decimals, from integer seconds (money-adjacent: no float drift past 2 dp).
      hours: Math.round(Number(x.duration_s) / 36) / 100,
      note: x.note, billable: x.billable,
    }));
  }
  const r = await rows<Record<string, unknown>>(tx, sql`
    SELECT id, record_id, resource_id, lower(slot)::text AS start, upper(slot)::text AS "end", exclusive, note
    FROM booking WHERE ${where} AND cancelled_at IS NULL ORDER BY lower(slot), id LIMIT ${limit}`);
  return r.map((x) => ({
    id: x.id, record: x.record_id, resource: x.resource_id,
    start: new Date(String(x.start)).toISOString(), end: new Date(String(x.end)).toISOString(), exclusive: x.exclusive, note: x.note,
  }));
}
