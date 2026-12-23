import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope, type AccessScope } from "@/lib/access/boards";
import { assertCanWrite } from "@/lib/access/decision";
import { one, pgCode, rows, toDate, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { readableCard } from "../card/access";
import { DomainError, notFound } from "../errors";
import { lockBooked, lockForWrite, type CommandContext } from "../records/commands";
import type { Id } from "../types";
import { readableRecordRefs, type RecordRef } from "./readable";
import { slaBookingScheduled } from "../sla/clock";

/**
 * ONE resource (a person, or a resource record) for a half-open slot [start, end). A new booking is
 * checked under a per-resource advisory lock taken BEFORE the record row lock. An overlap is
 * `booking_conflict` unless allowed; then it is stored non-exclusive and every read flags it. The table's
 * exclusion constraint backs the exclusive ones.
 * Booking needs `update` on the record, and read on a resource record. A refusal says WHEN the resource is
 * busy, but names only the records the booker can read.
 */

export type ResourceInput = { principalId: Id } | { recordId: Id };
export type ResourceView =
  | { kind: "person"; id: Id; name: string }
  | { kind: "record"; id: Id; displayId: string; title: string }
  | { kind: "hidden" };

export interface BookingView {
  id: Id; recordId: Id; resource: ResourceView;
  startsAt: Date; endsAt: Date; exclusive: boolean; note: string;
  overlaps: boolean;
  createdBy: Id; createdAt: Date;
}

export interface BookingConflict { startsAt: string; endsAt: string; record: RecordRef | null }

const invalid = (message: string, details?: Record<string, unknown>) => new DomainError("validation", message, details);
const MAX_SLOT_MS = 366 * 24 * 60 * 60 * 1000;

function parseInstant(v: unknown, what: string, field: string): Date {
  const d = v instanceof Date ? v : typeof v === "string" && v.trim() ? new Date(v) : null;
  if (!d || Number.isNaN(d.getTime())) throw invalid(`${what} must be a date and time.`, { field });
  return d;
}

const slotSql = (s: Date, e: Date) => sql`tstzrange(${s.toISOString()}::timestamptz, ${e.toISOString()}::timestamptz, '[)')`;

const BOOKING_SELECT = sql`
  SELECT b.id, b.record_id, b.resource_principal_id, b.resource_record_id, b.exclusive, b.note, b.created_by, b.created_at,
         lower(b.slot) AS starts_at, upper(b.slot) AS ends_at, p.name AS person_name,
         EXISTS (SELECT 1 FROM booking o WHERE o.resource_id = b.resource_id AND o.id <> b.id
                   AND o.cancelled_at IS NULL AND o.slot && b.slot) AS overlaps
  FROM booking b LEFT JOIN principal p ON p.id = b.resource_principal_id`;

async function views(tx: Tx, scope: AccessScope, r: Array<Record<string, unknown>>): Promise<BookingView[]> {
  const resourceRefs = await readableRecordRefs(tx, scope, r.flatMap((x) => (x.resource_record_id ? [x.resource_record_id as Id] : [])));
  return r.map((x) => {
    let resource: ResourceView;
    if (x.resource_principal_id) resource = { kind: "person", id: x.resource_principal_id as Id, name: x.person_name as string };
    else {
      const ref = resourceRefs.get(x.resource_record_id as Id);
      resource = ref ? { kind: "record", ...ref } : { kind: "hidden" };
    }
    return {
      id: x.id as Id, recordId: x.record_id as Id, resource,
      startsAt: toDate(x.starts_at)!, endsAt: toDate(x.ends_at)!, exclusive: x.exclusive as boolean, note: x.note as string,
      overlaps: x.overlaps as boolean, createdBy: x.created_by as Id, createdAt: toDate(x.created_at)!,
    };
  });
}

async function overlapping(tx: Tx, resourceId: Id, s: Date, e: Date): Promise<Array<{ record_id: Id; starts_at: unknown; ends_at: unknown }>> {
  return rows(tx, sql`
    SELECT record_id, lower(slot) AS starts_at, upper(slot) AS ends_at FROM booking
    WHERE resource_id = ${resourceId} AND cancelled_at IS NULL AND slot && ${slotSql(s, e)}
    ORDER BY lower(slot)`);
}

export interface CreateBookingInput {
  recordId: Id; resource: ResourceInput;
  startsAt: string | Date; endsAt: string | Date;
  note?: string;
  /** Stored non-exclusive, flagged. */
  allowOverlap?: boolean;
}

export async function createBooking(ctx: CommandContext, input: CreateBookingInput): Promise<BookingView> {
  if (!isUuid(input.recordId)) throw notFound();
  const res = input.resource as Partial<{ principalId: unknown; recordId: unknown }> | undefined;
  const byPerson = !!res && "principalId" in res;
  const resourceId = byPerson ? res!.principalId : res?.recordId;
  if (!res || !isUuid(resourceId) || ("principalId" in res && "recordId" in res))
    throw invalid("Pick one person or one resource to book.", { field: "resource" });
  const startsAt = parseInstant(input.startsAt, "The start", "startsAt");
  const endsAt = parseInstant(input.endsAt, "The end", "endsAt");
  if (endsAt <= startsAt) throw invalid("A booking must end after it starts.", { field: "endsAt" });
  if (endsAt.getTime() - startsAt.getTime() > MAX_SLOT_MS) throw invalid("A booking can be at most a year long.", { field: "endsAt" });
  const note = typeof input.note === "string" ? input.note.trim() : "";
  if (note.length > 2000) throw invalid("Notes can be up to 2000 characters.", { field: "note" });

  // lockForWrite runs this BEFORE the row lock, after its own read check.
  const { scope, rec, view } = await lockForWrite(ctx, input.recordId, async () => {
    await lockBooked(ctx.tx, resourceId);
  });
  assertCanWrite(scope, "update", view, view);
  if (rec.row.archivedAt) throw invalid("This record is archived. Restore it first.");
  const ws = rec.row.workspaceId;

  if (byPerson) {
    const p = await one<{ id: Id }>(ctx.tx, sql`
      SELECT id FROM principal WHERE id = ${resourceId} AND workspace_id = ${ws}
        AND deactivated_at IS NULL AND kind IN ('member','guest','agent')`);
    if (!p) throw invalid("That person isn't an active member of this workspace.", { field: "resource" });
  } else {
    if (resourceId === rec.row.id) throw invalid("A record can't book itself.", { field: "resource" });
    // A resource record the booker can't read doesn't exist, as far as they know.
    const ok = await readableRecordRefs(ctx.tx, scope, [resourceId]);
    if (!ok.has(resourceId)) throw notFound("resource");
  }

  const clash = await overlapping(ctx.tx, resourceId, startsAt, endsAt);
  if (clash.length && !input.allowOverlap) {
    const refs = await readableRecordRefs(ctx.tx, scope, clash.map((c) => c.record_id));
    const conflicts: BookingConflict[] = clash.map((c) => ({
      startsAt: toDate(c.starts_at)!.toISOString(), endsAt: toDate(c.ends_at)!.toISOString(), record: refs.get(c.record_id) ?? null,
    }));
    throw new DomainError("booking_conflict",
      clash.length === 1 ? "That's already booked for part of this time." : `That's already booked ${clash.length} times during this time.`,
      { conflicts });
  }

  const id = newId();
  try {
    await ctx.tx.execute(sql`
      INSERT INTO booking (id, workspace_id, record_id, resource_principal_id, resource_record_id, slot, exclusive, note, created_by, created_at)
      VALUES (${id}, ${ws}, ${rec.row.id}, ${byPerson ? resourceId : null}, ${byPerson ? null : resourceId}, ${slotSql(startsAt, endsAt)},
              ${clash.length === 0}, ${note}, ${ctx.actor.principal.id}, ${(ctx.now ?? new Date()).toISOString()}::timestamptz)`);
  } catch (e) {
    if (pgCode(e) === "23P01") throw new DomainError("booking_conflict", "That's already booked for part of this time.", { conflicts: [] });
    throw e;
  }
  await slaBookingScheduled(ctx.tx, rec.row.id, ctx.now ?? new Date());
  return (await views(ctx.tx, scope, await rows(ctx.tx, sql`${BOOKING_SELECT} WHERE b.id = ${id}`)))[0]!;
}

/** Needs `update` on its record; unknown or unreadable is not_found. */
export async function cancelBooking(ctx: CommandContext, input: { bookingId: Id }): Promise<void> {
  if (!isUuid(input.bookingId)) throw notFound("booking");
  const head = await one<{ record_id: Id }>(ctx.tx, sql`
    SELECT record_id FROM booking WHERE id = ${input.bookingId} AND workspace_id = ${ctx.actor.principal.workspaceId} AND cancelled_at IS NULL`);
  if (!head) throw notFound("booking");
  let locked;
  try {
    locked = await lockForWrite(ctx, head.record_id);
  } catch (e) {
    if (e instanceof DomainError && e.code === "not_found") throw notFound("booking");
    throw e;
  }
  assertCanWrite(locked.scope, "update", locked.view, locked.view);
  const r = await one<{ id: Id }>(ctx.tx, sql`
    UPDATE booking SET cancelled_at = ${(ctx.now ?? new Date()).toISOString()}::timestamptz, cancelled_by = ${ctx.actor.principal.id}
    WHERE id = ${input.bookingId} AND record_id = ${head.record_id} AND cancelled_at IS NULL RETURNING id`);
  if (!r) throw notFound("booking");
}

export async function listBookings(tx: Tx, actor: Actor, recordId: Id): Promise<BookingView[]> {
  const { scope, rec } = await readableCard(tx, actor, recordId);
  return views(tx, scope, await rows(tx, sql`
    ${BOOKING_SELECT} WHERE b.record_id = ${rec.row.id} AND b.cancelled_at IS NULL ORDER BY lower(b.slot), b.id`));
}

/** In words, if who or what was on just-restored records was booked elsewhere meanwhile. */
export async function bookingClash(tx: Tx, actor: Actor, recordIds: Id[]): Promise<string | undefined> {
  if (!recordIds.length) return undefined;
  const again = await rows<Record<string, unknown>>(tx, sql`
    SELECT * FROM (${BOOKING_SELECT} WHERE b.record_id::text = ANY(${`{${recordIds.join(",")}}`}::text[]) AND b.cancelled_at IS NULL AND upper(b.slot) > now()) x
    WHERE x.overlaps ORDER BY x.starts_at, x.id`);
  const who = [...new Set((await views(tx, await loadAccessScope(tx, actor), again)).map(({ resource: r }) => (r.kind === "person" ? r.name : r.kind === "record" ? r.title : "Something it books")))];
  return who.length ? `${who.join(", ")} ${who.length === 1 ? "is" : "are"} now double-booked: another record has the same time.` : undefined;
}

export interface ResourceBooking extends BookingView { record: RecordRef }

/**
 * Only on records the READER can read; the `overlaps` flag on the visible ones still says the resource is
 * busy.
 */
export async function resourceBookings(
  tx: Tx, actor: Actor, input: { resource: ResourceInput; from: Date; to: Date }, scope?: AccessScope,
): Promise<ResourceBooking[]> {
  const s = scope ?? await loadAccessScope(tx, actor);
  const resourceId = "principalId" in input.resource ? input.resource.principalId : input.resource.recordId;
  if (!isUuid(resourceId)) return [];
  const r = await rows<Record<string, unknown>>(tx, sql`
    ${BOOKING_SELECT} WHERE b.workspace_id = ${actor.principal.workspaceId} AND b.resource_id = ${resourceId}
      AND b.cancelled_at IS NULL AND b.slot && ${slotSql(input.from, input.to)}
    ORDER BY lower(b.slot), b.id`);
  const refs = await readableRecordRefs(tx, s, r.map((x) => x.record_id as Id));
  const visible = r.filter((x) => refs.has(x.record_id as Id));
  return (await views(tx, s, visible)).map((v) => ({ ...v, record: refs.get(v.recordId)! }));
}
