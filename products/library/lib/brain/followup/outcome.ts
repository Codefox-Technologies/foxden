/**
 * What happens to a follow-up draft. Library never sends one by itself.
 * - An answer goes through the room's own `replyToQuestion`, by a person who manages the room, never an
 * agent.
 * - A follow-up goes from the person's own mail and is then marked sent here.
 * - Only the room's managers discard one. Each is audited on the room.
 * - Anyone who may see the room may ask for one, never held back by the quiet period. Drafts are seen only
 * by the room's people (`roomFor`).
 */
import { and, desc, eq, inArray, isNull } from "drizzle-orm";
import type { Db, DbOrTx } from "@/lib/db/client";
import { brainFollowups, invitees, roomQuestions, rooms, users, type FollowupState } from "@/lib/db/schema";
import { questionRef } from "@/lib/integrations/fennec/questions";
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
 * Records what the person sent, as they changed it, and marks the questions its points answer as answered.
 * Sends nothing.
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

export async function discardFollowup(db: Db, viewer: Viewer, id: string, now = new Date()): Promise<void> {
  await db.transaction(async (tx) => {
    const row = await waitingDraft(tx, viewer, id, { person: false });
    await tx.update(brainFollowups).set({ state: "discarded", decidedAt: now, decidedBy: viewer.id }).where(eq(brainFollowups.id, id));
    await recordRoom(tx, viewer, "room.followup_discarded", row.roomId, { followupId: id });
  });
}

/** `slot` keeps one ask one run (an MCP call's idempotency key, or a fresh id from the screen). */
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
  /** `ref` names the question on the task Fennec makes of it (lib/integrations/fennec/questions.ts). */
  question: { id: string; body: string; answeredAt: Date | null; ref: string } | null;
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
 * `waiting` (the default) is a draft whose reader is still invited and, for an answer, whose question is
 * still open.
 */
export async function listFollowups(db: DbOrTx, viewer: Viewer, filter: { roomId?: string; ownerId?: string; state?: "waiting" | "sent" | "discarded"; limit?: number } = {}): Promise<FollowupView[]> {
  const state = filter.state ?? "waiting";
  const rows = await db
    .select({ f: brainFollowups, room: rooms.name, name: invitees.name, revokedAt: invitees.revokedAt, qBody: roomQuestions.body, qAnswered: roomQuestions.answeredAt, qVisit: roomQuestions.visitId })
    .from(brainFollowups)
    .innerJoin(rooms, and(eq(rooms.organisationId, brainFollowups.organisationId), eq(rooms.id, brainFollowups.roomId)))
    .innerJoin(invitees, and(eq(invitees.organisationId, brainFollowups.organisationId), eq(invitees.id, brainFollowups.inviteeId)))
    .leftJoin(roomQuestions, eq(roomQuestions.id, brainFollowups.questionId))
    .where(and(eq(brainFollowups.organisationId, viewer.organisationId), isNull(rooms.deletedAt), eq(brainFollowups.state, state === "waiting" ? "draft" : state), ...(filter.roomId ? [eq(brainFollowups.roomId, filter.roomId)] : []), ...(filter.ownerId ? [eq(rooms.ownerId, filter.ownerId)] : [])))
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
      question: r.f.questionId ? { id: r.f.questionId, body: r.qBody ?? "", answeredAt: r.qAnswered, ref: questionRef({ id: r.f.questionId, visitId: r.qVisit }) } : null,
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
