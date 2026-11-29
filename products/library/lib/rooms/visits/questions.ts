/**
 * Questions answered in the room (0045; the rooms redesign §7): a reply written here is mailed to
 * the person who asked (the answer, no link) and shown to them, and to nobody else in the room, beside the item
 * they asked about. A question can also be marked answered when it was answered some other way. Fennec's task
 * for the question is left as it is (the owner's ruling: closing it is later, built with Fennec's side).
 *
 * Who answers: the room's owner and the people managing its space, as for every change to a room. Every reply
 * and mark is audited.
 */
import { and, asc, desc, eq, inArray, isNull } from "drizzle-orm";
import { email as mailConfig } from "@/lib/config/env";
import type { Db, DbOrTx } from "@/lib/db/client";
import { invitees, roomQuestions, roomReplies, users } from "@/lib/db/schema";
import { newId } from "@/lib/ids";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { Viewer } from "@/lib/spaces/access";
import { recordRoom, requireRoomManager, RoomRefusal, type RoomRow } from "../rooms";
import { HOME_KEY } from "./track";
import { itemTitles } from "./words";

/** The longest reply (0045's own limit). */
export const MAX_REPLY = 4000;

export type QuestionRow = typeof roomQuestions.$inferSelect;

async function managedQuestion(db: DbOrTx, viewer: Viewer, questionId: string): Promise<{ room: RoomRow; question: QuestionRow }> {
  const [question] = await db.select().from(roomQuestions).where(and(eq(roomQuestions.id, questionId), eq(roomQuestions.organisationId, viewer.organisationId)));
  if (!question) throw new RoomRefusal("That question is not on record any more.");
  const { room } = await requireRoomManager(db, viewer, question.roomId);
  return { room, question };
}

/**
 * Answers a question: the reply is kept, the question marked answered (if it was not), and the reply mailed to
 * the person who asked, while mail is set up. Answers the reply's id and whether it is on its way by mail. It may run
 * inside a caller's transaction (a follow-up draft sent as the answer, lib/brain/followup/outcome.ts).
 */
export async function replyToQuestion(db: DbOrTx, viewer: Viewer, questionId: string, text: string, now = new Date()): Promise<{ replyId: string; mailed: boolean }> {
  const { room, question } = await managedQuestion(db, viewer, questionId);
  const body = text.replace(/\r\n/g, "\n").trim();
  if (!body) throw new RoomRefusal("Write the answer first.");
  if (body.length > MAX_REPLY) throw new RoomRefusal(`An answer is at most ${MAX_REPLY} characters.`);
  const [asker] = await db.select({ revokedAt: invitees.revokedAt }).from(invitees).where(eq(invitees.id, question.inviteeId));
  const mailed = !!mailConfig() && !!asker && !asker.revokedAt;
  const id = newId("rrp");
  await db.transaction(async (tx) => {
    await tx.insert(roomReplies).values({ id, organisationId: room.organisationId, roomId: room.id, questionId: question.id, authorId: viewer.id, body, createdAt: now });
    await tx.update(roomQuestions).set({ answeredAt: now, answeredBy: viewer.id }).where(and(eq(roomQuestions.id, question.id), isNull(roomQuestions.answeredAt)));
    if (mailed) await enqueueDelivery(tx, "library.deliver.email.room-answer", { organisationId: room.organisationId, replyId: id }, { idempotencyKey: `room-answer:${id}` });
    await recordRoom(tx, viewer, "room.question_answered", room.id, { questionId: question.id, replyId: id, mailed });
  });
  return { replyId: id, mailed };
}

/** Marks a question answered (it was answered some other way), or not answered again. Nothing is sent. */
export async function markAnswered(db: Db, viewer: Viewer, questionId: string, answered: boolean, now = new Date()): Promise<void> {
  const { room, question } = await managedQuestion(db, viewer, questionId);
  if (!!question.answeredAt === answered) return;
  await db.transaction(async (tx) => {
    await tx.update(roomQuestions).set(answered ? { answeredAt: now, answeredBy: viewer.id } : { answeredAt: null, answeredBy: null }).where(eq(roomQuestions.id, question.id));
    await recordRoom(tx, viewer, answered ? "room.question_marked_answered" : "room.question_marked_open", room.id, { questionId: question.id });
  });
}

export interface AnsweredQuestion {
  id: string;
  body: string;
  askedAt: Date;
  answeredAt: Date | null;
  replies: Array<{ id: string; body: string; at: Date; by: string }>;
}

/**
 * The visitor's own questions, and the answers to them, on one item (or the room's home, `_home`), oldest
 * first: never another invitee's (the owner's ruling: an answer is seen only by the person who asked).
 */
export async function myQuestions(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, inviteeId: string, itemKey: string): Promise<AnsweredQuestion[]> {
  const asked = await db
    .select()
    .from(roomQuestions)
    .where(and(eq(roomQuestions.organisationId, room.organisationId), eq(roomQuestions.roomId, room.id), eq(roomQuestions.inviteeId, inviteeId), eq(roomQuestions.itemKey, itemKey)))
    .orderBy(asc(roomQuestions.createdAt));
  const replies = await repliesOf(db, asked.map((q) => q.id));
  return asked.map((q) => ({ id: q.id, body: q.body, askedAt: q.createdAt, answeredAt: q.answeredAt, replies: replies.get(q.id) ?? [] }));
}

/** Every reply to these questions, oldest first, with who wrote it. */
export async function repliesOf(db: DbOrTx, questionIds: string[]): Promise<Map<string, Array<{ id: string; body: string; at: Date; by: string }>>> {
  if (!questionIds.length) return new Map();
  const rows = await db
    .select({ r: roomReplies, by: users.name })
    .from(roomReplies)
    .innerJoin(users, and(eq(users.organisationId, roomReplies.organisationId), eq(users.id, roomReplies.authorId)))
    .where(inArray(roomReplies.questionId, questionIds))
    .orderBy(asc(roomReplies.createdAt));
  const out = new Map<string, Array<{ id: string; body: string; at: Date; by: string }>>();
  for (const { r, by } of rows) out.set(r.questionId, [...(out.get(r.questionId) ?? []), { id: r.id, body: r.body, at: r.createdAt, by }]);
  return out;
}

export interface WaitingQuestion {
  id: string;
  body: string;
  askedAt: Date;
  /** Who asked: the reply goes to them, and the reply box names them (G6). */
  from: { inviteeId: string; name: string; email: string };
  /** The item it was asked on ("the room's home" for none). */
  on: string;
  part: string | null;
}

/** The room's questions not yet answered, oldest first: the room's "Waiting on you". */
export async function waitingQuestions(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">): Promise<WaitingQuestion[]> {
  const rows = await db
    .select({ q: roomQuestions, name: invitees.name, email: invitees.email })
    .from(roomQuestions)
    .innerJoin(invitees, and(eq(invitees.organisationId, roomQuestions.organisationId), eq(invitees.id, roomQuestions.inviteeId)))
    .where(and(eq(roomQuestions.organisationId, room.organisationId), eq(roomQuestions.roomId, room.id), isNull(roomQuestions.answeredAt), isNull(invitees.revokedAt)))
    .orderBy(asc(roomQuestions.createdAt));
  const titles = await itemTitles(db, room.organisationId, [...new Set(rows.map((r) => r.q.itemKey))]);
  return rows.map(({ q, name, email }) => ({ id: q.id, body: q.body, askedAt: q.createdAt, from: { inviteeId: q.inviteeId, name, email }, on: titles.get(q.itemKey) ?? (q.itemKey === HOME_KEY ? "the room's home" : "an item since removed"), part: q.part }));
}

/** The latest reply to each of these questions, for MCP's `room_activity`. */
export async function latestReplies(db: DbOrTx, questionIds: string[]): Promise<Map<string, string>> {
  if (!questionIds.length) return new Map();
  const rows = await db.select({ q: roomReplies.questionId, body: roomReplies.body }).from(roomReplies).where(inArray(roomReplies.questionId, questionIds)).orderBy(desc(roomReplies.createdAt));
  const out = new Map<string, string>();
  for (const r of rows) if (!out.has(r.q)) out.set(r.q, r.body);
  return out;
}
