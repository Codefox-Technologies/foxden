/**
 * Over two minutes after a leaving beacon with nothing since (the next page sends an open, which keeps the
 * visit alive), or ten minutes with no beat. Past a room's `retention_days` a visit goes with everything
 * about it, inbox entries included.
 */
import { and, eq, inArray, isNotNull, isNull, lt, lte, or } from "drizzle-orm";
import { visitSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { roomEvents, roomQuestions, rooms, visits } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { afterVisit } from "@/lib/brain/followup/trigger";
import { queueFennecVisitById } from "@/lib/integrations/fennec/visits";
import { tooShort, visitProgress } from "./alerts";
import { IDLE_END_MS, LEAVE_GRACE_MS } from "./track";

export async function endVisits(db: Db, now = new Date()): Promise<number> {
  const t = now.getTime();
  const over = await db
    .select({ id: visits.id })
    .from(visits)
    .where(and(isNull(visits.endedAt), or(lte(visits.lastBeatAt, new Date(t - IDLE_END_MS)), and(isNotNull(visits.leavingAt), lte(visits.lastBeatAt, visits.leavingAt), lte(visits.leavingAt, new Date(t - LEAVE_GRACE_MS))))));
  let ended = 0;
  for (const { id } of over) {
    await db.transaction(async (tx) => {
      const [v] = await tx.update(visits).set({ endedAt: now }).where(and(eq(visits.id, id), isNull(visits.endedAt))).returning();
      if (!v) return;
      if (!v.openedAt && !v.quiet) await tx.update(visits).set({ quiet: tooShort(visitSettings().alertAfterSeconds) }).where(eq(visits.id, id));
      await tx.insert(roomEvents).values({ id: newId("rev"), organisationId: v.organisationId, roomId: v.roomId, inviteeId: v.inviteeId, visitId: v.id, kind: "end", data: { seconds: v.seconds }, at: now });
      if (v.openedAt) {
        await visitProgress(tx, v.id, now);
        const [room] = await tx.select().from(rooms).where(eq(rooms.id, v.roomId));
        if (room && !room.deletedAt) await afterVisit(tx, v, room);
      }
      // A visit under the threshold that asked a question was told to Fennec for it, so its end is told too.
      else if ((await tx.select({ id: roomQuestions.id }).from(roomQuestions).where(eq(roomQuestions.visitId, v.id)).limit(1)).length) await queueFennecVisitById(tx, v.id, now);
      ended++;
    });
  }
  return ended;
}

/** The kinds of the room log that are part of a visit's record, and go with it (a reference's refusal included, 0041). */
const VISIT_KINDS = ["visit", "view", "download", "question", "end", "reference.refused"];

/** Removes what each room's retention no longer keeps; answers how many visits went. */
export async function pruneVisits(db: Db, now = new Date()): Promise<number> {
  const kept = await db.select({ id: rooms.id, days: rooms.retentionDays }).from(rooms).where(isNotNull(rooms.retentionDays));
  let gone = 0;
  for (const room of kept) {
    const before = new Date(now.getTime() - room.days! * 86_400_000);
    const removed = await db.delete(visits).where(and(eq(visits.roomId, room.id), isNotNull(visits.endedAt), lt(visits.lastBeatAt, before))).returning({ id: visits.id });
    gone += removed.length;
    await db.delete(roomEvents).where(and(eq(roomEvents.roomId, room.id), isNull(roomEvents.visitId), inArray(roomEvents.kind, VISIT_KINDS), lt(roomEvents.at, before)));
    await db.delete(roomQuestions).where(and(eq(roomQuestions.roomId, room.id), isNull(roomQuestions.visitId), lt(roomQuestions.createdAt, before)));
  }
  return gone;
}

export const sweepNote = (ended: number, pruned: number) => (ended || pruned ? `[rooms] ${ended} visit(s) ended, ${pruned} past retention removed` : null);
