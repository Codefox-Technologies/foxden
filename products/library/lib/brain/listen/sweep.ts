/**
 * The listener's work on a schedule (B2), in the delivery lane's hourly brain sweep
 * (lib/outbox/handlers/brain.ts):
 *
 * - a call waiting for a client past its days (`forget_at`, the organisation's `waitingDays`) is deleted, with all it
 *   held: Library keeps a call only where it was filed;
 * - a call waiting to be asked about again (Fennec unreachable, or knowing nobody on it yet) is filed again once its
 *   `place_after` has come, by the same job a new push enqueues; so is a placed call whose company has just been given
 *   a space (H3b, ./awaiting.ts), to be filed there and moved out of the space for calls with no company.
 *
 * And at once, when an admin changes which calls arrive or names a space for calls with no company (H3,
 * ./changed.ts): every call of the organisation still waiting is asked about again, so a call that waited for want
 * of a space is filed there within its days, not forgotten.
 */
import { and, eq, inArray, isNull, like, lte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainCallPages, brainCalls } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { LISTEN_JOB } from "./receive";

/** The most waiting calls one sweep asks about again. */
const RETRY_BATCH = 200;

export async function sweepCalls(db: Db, now = new Date()): Promise<{ forgotten: number; retried: number }> {
  const forgotten = await db
    .delete(brainCalls)
    .where(and(eq(brainCalls.status, "waiting"), lte(brainCalls.forgetAt, now)))
    .returning({ id: brainCalls.meetingId });
  const due = await db
    .select({ organisationId: brainCalls.organisationId, meetingId: brainCalls.meetingId, hash: brainCalls.contentHash })
    .from(brainCalls)
    .where(and(inArray(brainCalls.status, ["waiting", "placed"]), lte(brainCalls.placeAfter, now)))
    .orderBy(brainCalls.placeAfter)
    .limit(RETRY_BATCH);
  for (const call of due) {
    await db.transaction(async (tx) => {
      await tx.update(brainCalls).set({ placeAfter: null }).where(and(eq(brainCalls.organisationId, call.organisationId), eq(brainCalls.meetingId, call.meetingId)));
      // One retry per call per hour: the hour is in the key, so a second sweep in the same hour adds nothing.
      const hour = now.toISOString().slice(0, 13);
      await enqueueDelivery(tx, LISTEN_JOB, { organisationId: call.organisationId, meetingId: call.meetingId }, { idempotencyKey: `${LISTEN_JOB}:${call.organisationId}:${call.meetingId}:${call.hash}:${hour}` });
    });
  }
  return { forgotten: forgotten.length, retried: due.length };
}

/** How long a filed phone call goes before Cape is read about it again (H14), and the most one sweep reads. */
export const CAPE_RECHECK_MS = 24 * 60 * 60_000;
const CAPE_RECHECK_BATCH = 20;

/**
 * Phone calls the brain filed are read from Cape again (H14), each a day after it was last read, a few a sweep, the
 * longest unread first, through the listener's own job (./file.ts), whatever the switches say: what Cape no longer
 * holds leaves every page the call is on (a summary its recording's retention took), a call Cape has emptied or no
 * longer has is forgotten and read no more (a deletion whose event never came), and notes written after the call was
 * filed reach its page. Marked read when queued, so one Cape will not answer about never crowds out the rest. Answers
 * how many.
 */
export async function sweepCapeCalls(db: Db, now = new Date()): Promise<number> {
  const due = await db
    .select({ organisationId: brainCalls.organisationId, meetingId: brainCalls.meetingId })
    .from(brainCalls)
    .where(and(eq(brainCalls.status, "placed"), like(brainCalls.meetingId, "cape:%"), lte(brainCalls.receivedAt, new Date(now.getTime() - CAPE_RECHECK_MS))))
    .orderBy(brainCalls.receivedAt)
    .limit(CAPE_RECHECK_BATCH);
  for (const call of due) {
    await db.transaction(async (tx) => {
      await tx.update(brainCalls).set({ receivedAt: now }).where(and(eq(brainCalls.organisationId, call.organisationId), eq(brainCalls.meetingId, call.meetingId)));
      await enqueueDelivery(tx, LISTEN_JOB, { organisationId: call.organisationId, meetingId: call.meetingId }, { idempotencyKey: `${LISTEN_JOB}:${call.organisationId}:${call.meetingId}:recheck:${now.toISOString()}` });
    });
  }
  return due.length;
}

/** Asks every waiting call of one organisation about again now (at most a sweep's batch), in the caller's transaction. */
export async function askWaitingAgain(db: DbOrTx, organisationId: string, at: Date): Promise<number> {
  const waiting = await db
    .select({ meetingId: brainCalls.meetingId, hash: brainCalls.contentHash })
    .from(brainCalls)
    .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.status, "waiting")))
    .orderBy(brainCalls.receivedAt)
    .limit(RETRY_BATCH);
  for (const call of waiting) {
    await db.update(brainCalls).set({ placeAfter: null }).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, call.meetingId)));
    // Keyed by the change, so each change asks once and a later one asks again.
    await enqueueDelivery(db, LISTEN_JOB, { organisationId, meetingId: call.meetingId }, { idempotencyKey: `${LISTEN_JOB}:${organisationId}:${call.meetingId}:${call.hash}:changed:${at.toISOString()}` });
  }
  return waiting.length;
}

/**
 * Call notes' `makeSpaces` switched on (H3b, ./changed.ts): every placed call on a page in the space for calls with no
 * company that had someone from outside on it is asked about again, so one whose company Fennec names now is filed in
 * that company's space, made where it has none, and moved there (./file.ts). The first batch now, in the caller's
 * transaction; the rest by the hourly sweep (`place_after`), a batch at a time. An internal meeting is never asked.
 */
export async function askFiledWithoutCompanyAgain(db: DbOrTx, organisationId: string, at: Date): Promise<number> {
  const marked = await db
    .update(brainCalls)
    .set({ placeAfter: at })
    .where(
      and(
        eq(brainCalls.organisationId, organisationId),
        eq(brainCalls.status, "placed"),
        sql`${brainCalls.payload} -> 'attendees' @> '[{"external": true}]'::jsonb`,
        sql`EXISTS (SELECT 1 FROM ${brainCallPages} WHERE ${brainCallPages.organisationId} = ${organisationId} AND ${brainCallPages.meetingId} = ${brainCalls.meetingId} AND ${isNull(brainCallPages.companyId)})`,
      ),
    )
    .returning({ meetingId: brainCalls.meetingId, hash: brainCalls.contentHash });
  for (const call of marked.slice(0, RETRY_BATCH)) {
    await db.update(brainCalls).set({ placeAfter: null }).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, call.meetingId)));
    await enqueueDelivery(db, LISTEN_JOB, { organisationId, meetingId: call.meetingId }, { idempotencyKey: `${LISTEN_JOB}:${organisationId}:${call.meetingId}:${call.hash}:spaces:${at.toISOString()}` });
  }
  return marked.length;
}
