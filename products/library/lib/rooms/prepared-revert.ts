/**
 * Reverting what an AI session prepared in rooms (release 7, item 6; ./prepare.ts), as part of reverting the
 * session (lib/ai-sessions/revert.ts, `revert_ai_session`). For each room the session prepared that the reverter
 * may see:
 *
 * - **Still held, and as the session left it:** it goes back to how it stood before the session's first change, or,
 *   when the session made it, it is deleted (softly, as Delete room does; a person can restore it).
 * - **Published since:** left as it is. What an outsider may see is a person's to change.
 * - **Changed by someone else since** (between two of the session's calls, or after its last): left as it is, for a
 *   person on its page. Nothing is forced, as with a page changed in the same place.
 * - A room the reverter can see but does not manage is listed and left.
 *
 * Each room is decided again under its lock, and its outcome kept with the session's record, so a retry or a second
 * revert applies nothing twice.
 */
import { and, asc, eq } from "drizzle-orm";
import type { Db } from "@/lib/db/client";
import { roomPreparedSessions, rooms } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { restoreSnapshot, sameSnapshot, snapshotOf, type RoomSnapshot } from "./prepare";
import { recordRoom, roomFor } from "./rooms";

export type RoomRevertOutcome = "reverted" | "deleted" | "published" | "changed-since" | "already-deleted" | "read-only";

export interface RoomRevert {
  roomId: string;
  name: string;
  outcome: RoomRevertOutcome;
}

/** Each outcome's words, before (a dry run) and after. */
export const ROOM_REVERT_WORDS: Record<RoomRevertOutcome, { would: string; did: string }> = {
  reverted: { would: "Would go back to how it was before the session.", did: "Went back to how it was before the session." },
  deleted: { would: "Would be deleted: the session made it, and a person can restore it.", did: "Deleted: the session made it, and a person can restore it." },
  published: { would: "Left as it is: it is published, so an outsider may see it, and reverting a session never changes what they see.", did: "Left as it is: it is published, so an outsider may see it, and reverting a session never changes what they see." },
  "changed-since": { would: "Left as it is: someone changed it after the session, so a person decides on its page.", did: "Left as it is: someone changed it after the session, so a person decides on its page." },
  "already-deleted": { would: "Left as it is: it is deleted.", did: "Left as it is: it is deleted." },
  "read-only": { would: "Left as it is: you do not manage this room.", did: "Left as it is: you do not manage this room." },
};

/** Whether the session prepared any room this reader may see. */
export async function preparedRoomsSeen(db: Db, reader: Viewer, sessionId: string): Promise<boolean> {
  const rows = await db.select({ roomId: roomPreparedSessions.roomId }).from(roomPreparedSessions).where(and(eq(roomPreparedSessions.organisationId, reader.organisationId), eq(roomPreparedSessions.sessionId, sessionId)));
  for (const r of rows) if (await roomFor(db, reader, r.roomId, { deleted: true })) return true;
  return false;
}

/** Reverts (or, with `dryRun`, says what reverting would do to) every room the session prepared that `person` may see. */
export async function revertPreparedRooms(db: Db, person: Viewer, sessionId: string, opts: { dryRun: boolean }, now = new Date()): Promise<RoomRevert[]> {
  const records = await db
    .select()
    .from(roomPreparedSessions)
    .where(and(eq(roomPreparedSessions.organisationId, person.organisationId), eq(roomPreparedSessions.sessionId, sessionId)))
    .orderBy(asc(roomPreparedSessions.roomId));
  const out: RoomRevert[] = [];
  for (const record of records) {
    const access = await roomFor(db, person, record.roomId, { deleted: true });
    // A room they cannot see is never touched or named.
    if (!access) continue;
    const { room } = access;
    const said = (outcome: RoomRevertOutcome) => out.push({ roomId: room.id, name: room.name, outcome });
    if (record.revertOutcome) {
      said(record.revertOutcome);
      continue;
    }
    // Published or deleted since, it is a person's now, whoever reverts.
    if (room.deletedAt || !room.held) {
      said(room.deletedAt ? "already-deleted" : "published");
      continue;
    }
    if (!access.manage) {
      said("read-only");
      continue;
    }
    const decided = await db.transaction(async (tx) => {
      const [now_] = await tx.select({ held: rooms.held, deletedAt: rooms.deletedAt }).from(rooms).where(eq(rooms.id, room.id)).for("update");
      if (now_?.deletedAt) return "already-deleted" as const;
      if (!now_?.held) return "published" as const;
      if (record.crossed || !sameSnapshot(await snapshotOf(tx, room), record.after)) return "changed-since" as const;
      const outcome = record.madeRoom ? ("deleted" as const) : ("reverted" as const);
      if (opts.dryRun) return outcome;
      if (record.madeRoom) await tx.update(rooms).set({ deletedAt: now, deletedBy: person.id, updatedAt: now }).where(eq(rooms.id, room.id));
      else await restoreSnapshot(tx, room, record.before as RoomSnapshot, person.id, now);
      await tx
        .update(roomPreparedSessions)
        .set({ revertedAt: now, revertedBy: person.id, revertOutcome: outcome })
        .where(and(eq(roomPreparedSessions.organisationId, record.organisationId), eq(roomPreparedSessions.sessionId, record.sessionId), eq(roomPreparedSessions.roomId, record.roomId)));
      await recordRoom(tx, person, "room.prepared_reverted", room.id, { session: sessionId, outcome });
      return outcome;
    });
    said(decided);
  }
  return out;
}
