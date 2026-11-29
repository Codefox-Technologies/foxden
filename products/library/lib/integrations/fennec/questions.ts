/**
 * A question asked in a room, as a task on the Fennec deal, as the old data room
 * made one: its words, where it was asked, whom to reply to, due that day on Fennec's business clock
 * (`renderRoomQuestionTask`). One `library.deliver.fennec.room-question` job per question, keyed by it, so
 * a retried call or a racing tab never makes two; Fennec takes the event's id once as well. The visit's
 * entry is brought up to date with it too (./visits.ts). A preview link's questions stay in Library.
 */
import { buildLibraryEvent, type LibraryRoomQuestion } from "@codefox/shared/contracts/library-fennec.ts";
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, roomQuestions, rooms } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { InviteeRow } from "@/lib/rooms/invitees";
import type { RoomRow } from "@/lib/rooms/rooms";
import { servedItem } from "@/lib/rooms/visits/parts";
import { HOME_KEY } from "@/lib/rooms/visits/track";
import { where } from "@/lib/rooms/visits/words";
import { noteTitles, queueFennecVisit, roomRef, tellsFennec, visitorRef, visitRef } from "./visits";

export async function queueFennecQuestion(tx: DbOrTx, at: { room: RoomRow; invitee: InviteeRow; visitId: string; questionId: string; now: Date }): Promise<void> {
  if (!tellsFennec(at.room, at.invitee)) return;
  await enqueueDelivery(tx, "library.deliver.fennec.room-question", { organisationId: at.room.organisationId, questionId: at.questionId }, { idempotencyKey: `fennec-question:${at.questionId}` });
  await queueFennecVisit(tx, at);
}

/** The question as `library.room.question`; null when it has gone or should not be told. */
export async function questionEvent(db: DbOrTx, organisationId: string, questionId: string, opts: { id: string; now?: Date }): Promise<LibraryRoomQuestion | null> {
  const [row] = await db
    .select({ q: roomQuestions, invitee: invitees, room: rooms })
    .from(roomQuestions)
    .innerJoin(invitees, and(eq(invitees.organisationId, roomQuestions.organisationId), eq(invitees.id, roomQuestions.inviteeId)))
    .innerJoin(rooms, and(eq(rooms.organisationId, roomQuestions.organisationId), eq(rooms.id, roomQuestions.roomId)))
    .where(and(eq(roomQuestions.organisationId, organisationId), eq(roomQuestions.id, questionId)));
  if (!row || !tellsFennec(row.room, row.invitee)) return null;
  const { q, invitee, room } = row;
  const title = (await noteTitles(db, organisationId, [q.itemKey])).get(q.itemKey) ?? "an item since removed";
  const part = q.part && q.itemKey !== HOME_KEY ? (await servedItem(db, room, { id: invitee.id, email: invitee.email }, q.itemKey))?.parts.find((p) => p.id === q.part)?.title : null;
  return buildLibraryEvent({
    type: "library.room.question",
    orgId: organisationId,
    id: opts.id,
    emittedAt: opts.now ?? new Date(),
    room: roomRef(room),
    invitee: visitorRef(invitee),
    question: { id: q.id, ref: `${visitRef(q.visitId ?? q.id)}-q${q.id.slice(q.id.indexOf("_") + 1).slice(0, 10)}`, body: q.body, on: where(title, part ?? null).slice(0, 700), askedAt: q.createdAt.toISOString() },
  });
}
