import { admittedByFeed } from "@/lib/access/feed";
import { sql } from "drizzle-orm";
import type { Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { canReadRecord, recordAccessView } from "@/lib/access/decision";
import { one, rows, toDate, withCommandTx, type Tx } from "@/lib/db/tx";
import { isUuid, newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { queuePush } from "@/lib/push/queue";
import { readableCard, readerActor } from "../card/access";
import { loadTypeDefs, typeOfRecord } from "../defs";
import { DomainError, notFound } from "../errors";
import { loadRecords } from "../records/rows";
import { rolesOf } from "../roles";
import type { Id, ObjectTypeDef, RecordRow } from "../types";
import type { AccessScope } from "@/lib/access/boards";

/**
 * Only the person who set a reminder ever lists, changes or hears of it: nothing about one reaches a
 * record's activity, live frames, the workspace file or a template.
 * If the owner can no longer read the record when it is due, it is dropped silently.
 * A due-date alert for the same person and record within MERGE_WINDOW_MS is the same moment told twice:
 * whichever arrives second joins the first.
 */
export type ReminderState = "pending" | "fired" | "dropped" | "cancelled";
export interface ReminderView {
  id: Id; recordId: Id; remindAt: Date; note: string | null; state: ReminderState;
  /** Fired: whether the record was closed by then. */
  closed: boolean | null; firedAt: Date | null; createdAt: Date;
}

export const NOTE_MAX = 500;
/** On one record, and in all. */
export const MAX_PER_RECORD = 10;
export const MAX_PENDING = 500;
/** Five years. */
export const MAX_AHEAD_MS = 5 * 366 * 86_400_000;
/** For a slow request, or a clock a little out. */
const PAST_GRACE_MS = 60_000;
export const MERGE_WINDOW_MS = 5 * 60_000;

function requirePerson(actor: Actor, write: boolean): void {
  const k = actor.principal.kind;
  if (k !== "member" && k !== "guest") throw new DomainError("forbidden", "Only a person keeps reminders.");
  if (write && actor.scope === "read") throw new DomainError("forbidden", "This key can only read.");
}

const viewOf = (r: Record<string, unknown>): ReminderView => ({
  id: r.id as Id, recordId: r.record_id as Id, remindAt: toDate(r.remind_at)!, note: (r.note as string | null) ?? null,
  state: r.state as ReminderState, closed: (r.closed as boolean | null) ?? null, firedAt: toDate(r.fired_at), createdAt: toDate(r.created_at)!,
});

/** Empty is none. */
export function cleanNote(note: unknown): string | null {
  if (note === null || note === undefined) return null;
  if (typeof note !== "string") throw new DomainError("validation", "A note is text.", { field: "note" });
  const t = note.replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, "").trim();
  if (t.length > NOTE_MAX) throw new DomainError("validation", `A note can be at most ${NOTE_MAX} characters.`, { field: "note" });
  return t || null;
}

/** From now (a minute's grace) to five years ahead, to the minute. */
export function checkWhen(at: Date, now = new Date()): Date {
  if (Number.isNaN(at.getTime())) throw new DomainError("validation", "That isn't a time.", { field: "at" });
  if (at.getTime() < now.getTime() - PAST_GRACE_MS) throw new DomainError("validation", "That time has passed. Pick one in the future.", { field: "at" });
  if (at.getTime() > now.getTime() + MAX_AHEAD_MS) throw new DomainError("validation", "A reminder can be at most five years ahead.", { field: "at" });
  const t = new Date(Math.max(at.getTime(), now.getTime()));
  t.setUTCSeconds(0, 0);
  return t.getTime() < now.getTime() - PAST_GRACE_MS ? now : t;
}

async function book(tx: Tx, id: Id, at: Date): Promise<void> {
  const iso = at.toISOString();
  await enqueueJob(tx, "reminder.fire", { reminderId: id, at: iso }, { idempotencyKey: `reminder.fire:${id}:${iso}`, runAt: at });
}

/**
 * With `id`, changes one of their own that hasn't fired. Run inside withCommandTx. An archived record
 * takes one too.
 */
export async function setReminder(tx: Tx, actor: Actor, input: { recordId: Id; at: Date; note?: unknown; id?: Id; now?: Date }): Promise<ReminderView> {
  requirePerson(actor, true);
  const { rec } = await readableCard(tx, actor, input.recordId);
  const at = checkWhen(input.at, input.now);
  const note = cleanNote(input.note);
  const me = actor.principal.id;
  if (input.id !== undefined) {
    if (!isUuid(input.id)) throw notFound("reminder");
    const r = await one<Record<string, unknown>>(tx, sql`
      UPDATE reminder SET remind_at = ${at.toISOString()}::timestamptz, note = ${note}, updated_at = now()
      WHERE id = ${input.id} AND owner_id = ${me} AND record_id = ${rec.row.id} AND state = 'pending'
      RETURNING *`);
    if (!r) throw notFound("reminder");
    await book(tx, r.id as Id, at);
    return viewOf(r);
  }
  await tx.execute(sql`SELECT id FROM principal WHERE id = ${me} FOR UPDATE`);
  const [counts] = await rows<{ here: number; all: number }>(tx, sql`
    SELECT count(*) FILTER (WHERE record_id = ${rec.row.id})::int AS here, count(*)::int AS all
    FROM reminder WHERE owner_id = ${me} AND state = 'pending'`);
  if ((counts?.here ?? 0) >= MAX_PER_RECORD) throw new DomainError("validation", `You can have ${MAX_PER_RECORD} reminders waiting on one record. Remove one first.`);
  if ((counts?.all ?? 0) >= MAX_PENDING) throw new DomainError("validation", `You have ${MAX_PENDING} reminders waiting. Remove some first.`);
  const r = await one<Record<string, unknown>>(tx, sql`
    INSERT INTO reminder (id, workspace_id, owner_id, record_id, remind_at, note)
    VALUES (${newId()}, ${actor.principal.workspaceId}, ${me}, ${rec.row.id}, ${at.toISOString()}::timestamptz, ${note}) RETURNING *`);
  await book(tx, r!.id as Id, at);
  return viewOf(r!);
}

/** Unknown, someone else's or already fired: not found. */
export async function cancelReminder(tx: Tx, actor: Actor, id: Id): Promise<void> {
  requirePerson(actor, true);
  if (!isUuid(id)) throw notFound("reminder");
  const r = await one(tx, sql`
    UPDATE reminder SET state = 'cancelled', updated_at = now()
    WHERE id = ${id} AND owner_id = ${actor.principal.id} AND state = 'pending' RETURNING id`);
  if (!r) throw notFound("reminder");
}

/**
 * Soonest first: waiting ones and, with `past`, the last 50 that fired. Only on records they can still
 * read.
 */
export async function listReminders(tx: Tx, actor: Actor, opts: { recordId?: Id; past?: boolean } = {}): Promise<ReminderView[]> {
  requirePerson(actor, false);
  if (opts.recordId !== undefined) await readableCard(tx, actor, opts.recordId);
  const me = actor.principal.id;
  const where = opts.recordId ? sql`AND record_id = ${opts.recordId}` : sql``;
  const waiting = await rows<Record<string, unknown>>(tx, sql`
    SELECT * FROM reminder WHERE owner_id = ${me} AND state = 'pending' ${where} ORDER BY remind_at, id LIMIT ${MAX_PENDING}`);
  const fired = opts.past ? await rows<Record<string, unknown>>(tx, sql`
    SELECT * FROM reminder WHERE owner_id = ${me} AND state = 'fired' ${where} ORDER BY fired_at DESC, id LIMIT 50`) : [];
  const all = [...waiting, ...fired].map(viewOf);
  if (opts.recordId) return all;
  return keepReadable(tx, actor, all);
}

async function keepReadable(tx: Tx, actor: Actor, list: ReminderView[]): Promise<ReminderView[]> {
  if (!list.length) return list;
  const scope = await loadAccessScope(tx, actor);
  const ok = new Set<Id>();
  const byType = new Map<Id, Id[]>();
  for (const id of new Set(list.map((r) => r.recordId))) {
    const t = await typeOfRecord(tx, actor.principal.workspaceId, id);
    if (t) byType.set(t, [...(byType.get(t) ?? []), id]);
  }
  for (const [typeId, ids] of byType) {
    const defs = await loadTypeDefs(tx, typeId);
    for (const r of await loadRecords(tx, defs, ids)) if (canReadRecord(scope, recordAccessView(defs, r.row))) ok.add(r.row.id);
  }
  return list.filter((r) => ok.has(r.recordId));
}

/** Archived, or its main status (one the owner can see) done or cancelled. */
export function isClosed(defs: ObjectTypeDef, row: RecordRow, scope: AccessScope): boolean {
  if (row.archivedAt) return true;
  const status = rolesOf(defs, scope.rules.hidden).status;
  if (!status) return false;
  const v = row.values[status.key];
  const stage = (defs.stages.get(status.id) ?? []).find((s) => s.id === v || s.key === v);
  return stage?.category === "done" || stage?.category === "cancelled";
}

export type FireOutcome = "fired" | "merged" | "dropped" | "skipped";

/** Only if it still waits for exactly `at`: a moved reminder booked a new job. */
export async function fireReminder(p: Record<string, unknown>): Promise<FireOutcome> {
  if (!isUuid(p.reminderId) || typeof p.at !== "string") return "skipped";
  return withCommandTx(async (tx) => {
    const r = await one<{ id: Id; workspace_id: Id; owner_id: Id; record_id: Id; remind_at: unknown; state: string }>(tx, sql`
      SELECT id, workspace_id, owner_id, record_id, remind_at, state FROM reminder WHERE id = ${p.reminderId} FOR UPDATE`);
    if (!r || r.state !== "pending" || toDate(r.remind_at)!.toISOString() !== p.at) return "skipped";
    const drop = async (): Promise<FireOutcome> => {
      await tx.execute(sql`UPDATE reminder SET state = 'dropped', updated_at = now() WHERE id = ${r.id}`);
      return "dropped";
    };
    const who = await readerActor(tx, r.workspace_id, r.owner_id);
    if (!who || who.principal.kind === "agent" || !await admittedByFeed(who.principal.id, who.principal.kind)) return drop();
    const typeId = await typeOfRecord(tx, r.workspace_id, r.record_id);
    if (!typeId) return drop();
    const defs = await loadTypeDefs(tx, typeId);
    const [rec] = await loadRecords(tx, defs, [r.record_id]);
    const scope = await loadAccessScope(tx, who);
    if (!rec || !canReadRecord(scope, recordAccessView(defs, rec.row))) return drop();
    const closed = isClosed(defs, rec.row, scope);
    await tx.execute(sql`UPDATE reminder SET state = 'fired', fired_at = now(), closed = ${closed}, updated_at = now() WHERE id = ${r.id}`);
    // One entry for both, told again.
    await lockDelivery(tx, r.owner_id, r.record_id);
    const since = new Date(toDate(r.remind_at)!.getTime() - MERGE_WINDOW_MS);
    const until = new Date(toDate(r.remind_at)!.getTime() + MERGE_WINDOW_MS);
    const merged = await one<{ id: Id }>(tx, sql`
      UPDATE notification n SET reminder_id = ${r.id}, read_at = NULL, sort_key = (SELECT max(id) FROM record_event)
      WHERE n.id = (
        SELECT a.id FROM notification a JOIN automation_run ar ON ar.id::text = split_part(a.effect_id, ':', 1)
        WHERE a.recipient_id = ${r.owner_id} AND a.record_id = ${r.record_id} AND a.kind = 'automation' AND a.reminder_id IS NULL
          AND a.archived_at IS NULL AND a.created_at >= ${since.toISOString()}::timestamptz AND a.created_at <= ${until.toISOString()}::timestamptz AND ar.event->>'kind' = 'date.reached'
        ORDER BY a.created_at DESC LIMIT 1 FOR UPDATE OF a)
      RETURNING n.id`);
    if (merged) {
      await queuePush(tx, r.owner_id, r.record_id);
      return "merged";
    }
    const anchor = await one<{ id: string }>(tx, sql`SELECT max(id)::text AS id FROM record_event WHERE record_id = ${r.record_id}`);
    if (!anchor?.id) return drop(); // A record always has its created event; without one there is nothing to anchor on.
    await tx.execute(sql`
      INSERT INTO notification (id, workspace_id, recipient_id, record_id, event_id, kind, actor_id, reminder_id, sort_key)
      VALUES (${newId()}, ${r.workspace_id}, ${r.owner_id}, ${r.record_id}, ${anchor.id}, 'reminder', ${r.owner_id}, ${r.id},
              (SELECT max(id) FROM record_event))`);
    await queuePush(tx, r.owner_id, r.record_id);
    return "fired";
  });
}

/**
 * The reminder entry becomes the alert (its message, automation and effect id, so a retry still finds it
 * written once) and keeps its reminder. True when it merged; the caller then writes nothing.
 */
export async function mergeDueAlert(tx: Tx, a: { runId: Id; recipientId: Id; recordId: Id; message: string; actorId: Id; effectId: string }): Promise<boolean> {
  const run = await one<{ kind: string | null }>(tx, sql`SELECT event->>'kind' AS kind FROM automation_run WHERE id = ${a.runId}`);
  if (run?.kind !== "date.reached") return false;
  await lockDelivery(tx, a.recipientId, a.recordId);
  const since = new Date(Date.now() - MERGE_WINDOW_MS);
  const r = await one<{ id: Id }>(tx, sql`
    UPDATE notification n SET kind = 'automation', message = ${a.message}, actor_id = ${a.actorId}, effect_id = ${a.effectId},
           read_at = NULL, sort_key = (SELECT max(id) FROM record_event)
    WHERE n.id = (
      SELECT id FROM notification WHERE recipient_id = ${a.recipientId} AND record_id = ${a.recordId} AND kind = 'reminder'
        AND archived_at IS NULL AND created_at >= ${since.toISOString()}::timestamptz ORDER BY created_at DESC LIMIT 1 FOR UPDATE)
    RETURNING n.id`);
  return !!r;
}


// Both jobs can arrive in the same worker tick: serialise their lookup and insert per recipient and
// record.
async function lockDelivery(tx: Tx, ownerId: Id, recordId: Id) {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${"reminder:" + ownerId + ":" + recordId}, 0))`);
}
