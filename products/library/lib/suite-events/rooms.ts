/**
 * The room events: `library.room.opened`, when a visit counts as an open (lib/rooms/visits/alerts.ts `visitOpened`,
 * past the room's threshold, never a preview), and `library.room.question_asked`, when a question lands in a room's
 * question box (lib/rooms/visits/ingest.ts `ask`). An open is said the first time each visitor opens the room, then at
 * most once a day: a visit that resumes, or a second visit that day, says nothing new. Ids only: the invitee is named
 * by the room's own id for them, never by their address.
 */
import { and, eq, gt, isNull, ne } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { shareViews, visits } from "@/lib/db/schema";
import { suiteEventsConfig } from "./config";
import { emitSuiteEvent } from "./emit";

export const OPENED_ONCE_IN_MS = 24 * 60 * 60 * 1000;

type Room = { id: string; organisationId: string; spaceId: string };

export async function emitRoomOpened(tx: DbOrTx, at: { room: Room; inviteeId: string; visitId: string; now: Date }): Promise<void> {
  if (!suiteEventsConfig()) return;
  const [earlier] = await tx
    .select({ id: visits.id })
    .from(visits)
    .where(and(eq(visits.roomId, at.room.id), eq(visits.inviteeId, at.inviteeId), ne(visits.id, at.visitId), gt(visits.openedAt, new Date(at.now.getTime() - OPENED_ONCE_IN_MS))))
    .limit(1);
  if (earlier) return;
  await emitSuiteEvent(tx, {
    organisationId: at.room.organisationId,
    type: "library.room.opened",
    subject: { roomId: at.room.id, spaceId: at.room.spaceId },
    data: { inviteeId: at.inviteeId },
  });
}

export async function emitQuestionAsked(tx: DbOrTx, at: { room: Room; inviteeId: string; questionId: string }): Promise<void> {
  await emitSuiteEvent(tx, {
    organisationId: at.room.organisationId,
    type: "library.room.question_asked",
    subject: { roomId: at.room.id, spaceId: at.room.spaceId, questionId: at.questionId },
    data: { inviteeId: at.inviteeId },
  });
}

/**
 * `library.share.opened`: a page shared by email or by link opened outside (the outside share page, before its view is
 * logged in `share_views`), the first time, then at most once a day for each share. A colleague's view is not one.
 */
export async function emitShareOpened(
  db: DbOrTx,
  at: { share: { id: string; organisationId: string; pageId: string; kind: string }; version: number; now?: Date },
): Promise<void> {
  if (!suiteEventsConfig() || (at.share.kind !== "email" && at.share.kind !== "link")) return;
  const now = at.now ?? new Date();
  const [earlier] = await db
    .select({ id: shareViews.id })
    .from(shareViews)
    .where(and(eq(shareViews.shareId, at.share.id), isNull(shareViews.viewerId), gt(shareViews.viewedAt, new Date(now.getTime() - OPENED_ONCE_IN_MS))))
    .limit(1);
  if (earlier) return;
  await emitSuiteEvent(db, {
    organisationId: at.share.organisationId,
    type: "library.share.opened",
    subject: { shareId: at.share.id, pageId: at.share.pageId },
    data: { kind: at.share.kind, version: at.version },
  });
}
