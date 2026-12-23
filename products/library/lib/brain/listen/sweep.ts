/**
 * Run hourly in the delivery lane: a waiting call past its days (`forget_at`) is deleted with all it held,
 * and one whose `place_after` has come is asked about again by the job a new push enqueues.
 */
import { and, eq, inArray, isNull, like, lte, sql } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainCallPages, brainCalls } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { LISTEN_JOB } from "./receive";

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

/** How long a filed phone call goes before Cape is read about it again, and the most one sweep reads. */
const CAPE_RECHECK_MS = 24 * 60 * 60_000;
const CAPE_RECHECK_BATCH = 20;

/**
 * Filed phone calls are read from Cape again, each a day after it was last read, the longest unread first,
 * whatever the switches say: this catches a deletion whose event never came. Marked read when queued, so
 * one Cape will not answer about never crowds out the rest.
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

/** The first batch now, in the caller's transaction, the rest by the hourly sweep (`place_after`). */
export async function askWaitingAgain(db: DbOrTx, organisationId: string, at: Date): Promise<number> {
  const waiting = await db
    .update(brainCalls)
    .set({ placeAfter: at })
    .where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.status, "waiting")))
    .returning({ meetingId: brainCalls.meetingId, hash: brainCalls.contentHash, receivedAt: brainCalls.receivedAt });
  waiting.sort((a, b) => a.receivedAt.getTime() - b.receivedAt.getTime());
  for (const call of waiting.slice(0, RETRY_BATCH)) {
    await db.update(brainCalls).set({ placeAfter: null }).where(and(eq(brainCalls.organisationId, organisationId), eq(brainCalls.meetingId, call.meetingId)));
    // Keyed by the change, so each change asks once and a later one asks again.
    await enqueueDelivery(db, LISTEN_JOB, { organisationId, meetingId: call.meetingId }, { idempotencyKey: `${LISTEN_JOB}:${organisationId}:${call.meetingId}:${call.hash}:changed:${at.toISOString()}` });
  }
  return waiting.length;
}

/**
 * For `makeSpaces` switched on: every call filed with no company that had someone from outside on it is
 * asked about again. An internal meeting is never asked. The first batch now, in the caller's transaction,
 * the rest by the hourly sweep.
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
