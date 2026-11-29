/**
 * What happens to a follow-up draft (B5). **Library never sends one** (rule 1: one gate, at the door
 * out). The draft waits for a person:
 *
 * - **An answer** (a draft for one question) is sent through the room's own answer (lib/rooms/visits/questions.ts
 *   `replyToQuestion`, 0045): mailed to the reader and shown to them alone beside the item, the question marked
 *   answered. By a person who manages the room, never an agent; what they sent is kept beside what the brain wrote.
 * - **A follow-up** (a note after reading) goes from the person's own mail (the screen opens it with the text), and is
 *   then marked sent here: recorded, and the questions its points answer are marked answered. Nothing is sent from here.
 * - **Discarded,** by the room's managers. Either way it is audited on the room.
 * - **Asked for** by anyone who may see the room (its owner and the people who may edit pages in its space), for a
 *   question or for a reader: drafted at once, never held back by the quiet period.
 *
 * Drafts are seen only by the room's people (`roomFor`), on its Activity tab and over MCP (`list_followups`).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainFollowups, invitees, roomQuestions, rooms, users, type FollowupState } from "@/lib/db/schema";
import { recordRoom, requireRoomManager, roomFor, RoomRefusal } from "@/lib/rooms/rooms";
import { MAX_REPLY, replyToQuestion } from "@/lib/rooms/visits/questions";
import { NotFoundError, type Viewer } from "@/lib/spaces/access";
import { draftFollowup, type DraftOutcome, type FollowupDeps } from "./draft";

export class FollowupRefused extends Error {}

type FollowupRow = typeof brainFollowups.$inferSelect;

const clean = (text: string) => text.replace(/\r\n/g, "\n").trim();

async function isPerson(db: DbOrTx, viewer: Viewer): Promise<boolean> {
  const [me] = await db.select({ kind: users.kind }).from(users).where(and(eq(users.id, viewer.id), eq(users.organisationId, viewer.organisationId)));
  return me?.kind === "person";
}

/** A waiting draft the viewer may decide on, locked: a room manager's, and only while it waits. */
async function waitingDraft(tx: DbOrTx, viewer: Viewer, id: string, opts: { person: boolean }): Promise<FollowupRow> {
  const [row] = await tx.select().from(brainFollowups).where(and(eq(brainFollowups.id, id), eq(brainFollowups.organisationId, viewer.organisationId))).for("update");
  if (!row) throw new NotFoundError("page");
  await requireRoomManager(tx, viewer, row.roomId);
  if (opts.person && !(await isPerson(tx, viewer))) throw new FollowupRefused("A person sends a draft, never an agent: an agent may prepare it, and a person who manages the room sends it.");
  if (row.state !== "draft") throw new FollowupRefused(row.state === "sent" ? "That draft was sent already." : "That draft was discarded.");
  return row;
}

function checkText(text: string): string {
  const body = clean(text);
  if (!body) throw new RoomRefusal("Write the message first.");
  if (body.length > MAX_REPLY) throw new RoomRefusal(`A message is at most ${MAX_REPLY} characters.`);
  return body;
}

/** Sends an answer draft, as the person changed it, through the room's own answer. Answers whether it went by mail. */
export async function sendFollowupAnswer(db: Db, viewer: Viewer, id: string, text: string, now = new Date()): Promise<{ mailed: boolean }> {
  const body = checkText(text);
  return db.transaction(async (tx) => {
    const row = await waitingDraft(tx, viewer, id, { person: true });
    if (!row.questionId) throw new FollowupRefused("This draft answers no one question: send it from your own mail, then mark it sent.");
    const done = await replyToQuestion(tx, viewer, row.questionId, body, now);
    await tx.update(brainFollowups).set({ state: "sent", body, sentVia: "answer", replyId: done.replyId, decidedAt: now, decidedBy: viewer.id }).where(eq(brainFollowups.id, id));
    await recordRoom(tx, viewer, "room.followup_sent", row.roomId, { followupId: id, via: "answer", changed: body !== row.draft });
    return { mailed: done.mailed };
  });
}

/**
 * Records that a person sent a follow-up from their own mail, as they changed it, and marks the questions its points
 * answer as answered. Sends nothing.
 */
export async function markFollowupSent(db: Db, viewer: Viewer, id: string, text: string, now = new Date()): Promise<void> {
  const body = checkText(text);
  await db.transaction(async (tx) => {
    const row = await waitingDraft(tx, viewer, id, { person: true });
    await tx.update(brainFollowups).set({ state: "sent", body, sentVia: "mail", decidedAt: now, decidedBy: viewer.id }).where(eq(brainFollowups.id, id));
    const answered = [...new Set([...(row.answers ?? []), ...(row.questionId ? [row.questionId] : [])])];
    if (answered.length)
      await tx
        .update(roomQuestions)
        .set({ answeredAt: now, answeredBy: viewer.id })
        .where(and(eq(roomQuestions.organisationId, viewer.organisationId), eq(roomQuestions.roomId, row.roomId), inArray(roomQuestions.id, answered), isNull(roomQuestions.answeredAt)));
    await recordRoom(tx, viewer, "room.followup_sent", row.roomId, { followupId: id, via: "mail", changed: body !== row.draft, answered });
  });
}

/** Discards a waiting draft. */
export async function discardFollowup(db: Db, viewer: Viewer, id: string, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await waitingDraft(tx, viewer, id, { person: false });
    await tx.update(brainFollowups).set({ state: "discarded", decidedAt: now, decidedBy: viewer.id }).where(eq(brainFollowups.id, id));
    await recordRoom(tx, viewer, "room.followup_discarded", row.roomId, { followupId: id });
  });
}

/**
 * A room person asks for a draft now: for one of a reader's questions, or for the reader. `slot` keeps one ask one run
 * (an MCP call's idempotency key, or a fresh id from the screen).
 */
export async function requestFollowup(db: Db, viewer: Viewer, ask: { roomId: string; questionId?: string; inviteeId?: string; slot: string }, deps: FollowupDeps = {}): Promise<DraftOutcome> {
  const access = await roomFor(db, viewer, ask.roomId);
  if (!access) throw new NotFoundError("page");
  let inviteeId = ask.inviteeId;
  if (ask.questionId) {
    const [q] = await db.select({ inviteeId: roomQuestions.inviteeId }).from(roomQuestions).where(and(eq(roomQuestions.id, ask.questionId), eq(roomQuestions.roomId, access.room.id)));
    if (!q) throw new FollowupRefused("That question is not on record in this room.");
    inviteeId = q.inviteeId;
  }
  if (!inviteeId) throw new FollowupRefused("Name a question or a reader of this room.");
  return draftFollowup(db, { organisationId: access.room.organisationId, roomId: access.room.id, inviteeId, trigger: "asked", questionId: ask.questionId, slot: `${viewer.id}:${ask.slot}` }, deps);
}

export interface FollowupView {
  id: string;
  room: { id: string; name: string };
  to: { inviteeId: string; name: string };
  trigger: FollowupRow["trigger"];
  question: { id: string; body: string; answeredAt: Date | null } | null;
  state: FollowupState;
  draft: string;
  body: string | null;
  points: FollowupRow["points"];
  answers: string[];
  createdAt: Date;
  decidedAt: Date | null;
  sentVia: FollowupRow["sentVia"];
}

export const FOLLOWUPS_MAX = 100;

/**
 * Drafts in the rooms the viewer may see, newest first: `waiting` (the default) is a draft whose reader is still
 * invited and, for an answer, whose question is still open; `sent` and `discarded` are what people decided.
 */
export async function listFollowups(db: DbOrTx, viewer: Viewer, filter: { roomId?: string; state?: "waiting" | "sent" | "discarded"; limit?: number } = {}): Promise<FollowupView[]> {
  const state = filter.state ?? "waiting";
  const rows = await db
    .select({ f: brainFollowups, room: rooms.name, name: invitees.name, revokedAt: invitees.revokedAt, qBody: roomQuestions.body, qAnswered: roomQuestions.answeredAt })
    .from(brainFollowups)
    .innerJoin(rooms, and(eq(rooms.organisationId, brainFollowups.organisationId), eq(rooms.id, brainFollowups.roomId)))
    .innerJoin(invitees, and(eq(invitees.organisationId, brainFollowups.organisationId), eq(invitees.id, brainFollowups.inviteeId)))
    .leftJoin(roomQuestions, eq(roomQuestions.id, brainFollowups.questionId))
    .where(and(eq(brainFollowups.organisationId, viewer.organisationId), isNull(rooms.deletedAt), eq(brainFollowups.state, state === "waiting" ? "draft" : state), ...(filter.roomId ? [eq(brainFollowups.roomId, filter.roomId)] : [])))
    .orderBy(desc(brainFollowups.createdAt), desc(brainFollowups.id))
    .limit(500);
  const seen = new Map<string, boolean>();
  const out: FollowupView[] = [];
  for (const r of rows) {
    if (state === "waiting" && (r.revokedAt || (r.f.questionId && r.qAnswered))) continue;
    if (!seen.has(r.f.roomId)) seen.set(r.f.roomId, !!(await roomFor(db, viewer, r.f.roomId)));
    if (!seen.get(r.f.roomId)) continue;
    out.push({
      id: r.f.id,
      room: { id: r.f.roomId, name: r.room },
      to: { inviteeId: r.f.inviteeId, name: r.name },
      trigger: r.f.trigger,
      question: r.f.questionId ? { id: r.f.questionId, body: r.qBody ?? "", answeredAt: r.qAnswered } : null,
      state: r.f.state,
      draft: r.f.draft,
      body: r.f.body,
      points: r.f.points,
      answers: r.f.answers,
      createdAt: r.f.createdAt,
      decidedAt: r.f.decidedAt,
      sentVia: r.f.sentVia,
    });
    if (out.length >= Math.min(Math.max(filter.limit ?? 20, 1), FOLLOWUPS_MAX)) break;
  }
  return out;
}
