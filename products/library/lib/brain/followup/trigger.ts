/**
 * When the brain drafts a follow-up: on a question, or when a visit that counted as an open ends and the
 * reader has read every item the room shows them, each for at least `REACHED_SECONDS`, over all their
 * visits. A preview link never triggers one. A person asking is never held back.
 * Each is queued in the transaction of what caused it, keyed by it. The job checks again whether the
 * reader really finished, and the quiet period (`quietHours`).
 */
import { and, eq, gt, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { brainFollowups, visitItems, visits } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { itemView, liveItems } from "@/lib/rooms/deliver";
import { sourceSpaceIds, type RoomRow } from "@/lib/rooms/rooms";
import { REACHED_SECONDS } from "@/lib/rooms/visits/track";
import { followupOptions, orgSwitch, whyOff } from "../settings";

export const FOLLOWUP_JOB = "library.deliver.brain.followup";

type FollowupCause = { trigger: "question"; questionId: string } | { trigger: "finished"; visitId: string };

type VisitRow = typeof visits.$inferSelect;

async function queue(tx: DbOrTx, room: Pick<RoomRow, "id" | "organisationId" | "spaceId">, inviteeId: string, cause: FollowupCause, key: string): Promise<boolean> {
  if (await whyOff(tx, room.organisationId, "followup", room.spaceId)) return false;
  const options = followupOptions((await orgSwitch(tx, room.organisationId, "followup")).options);
  if (cause.trigger === "question" ? !options.onQuestion : !options.onFinished) return false;
  await enqueueDelivery(tx, FOLLOWUP_JOB, { organisationId: room.organisationId, roomId: room.id, inviteeId, ...cause }, { idempotencyKey: `${FOLLOWUP_JOB}:${key}` });
  return true;
}

/** A question was asked (its preview check already made): queue its draft. Answers whether one was queued. */
export async function afterQuestion(tx: DbOrTx, at: { room: RoomRow; invitee: { id: string }; questionId: string }): Promise<boolean> {
  return queue(tx, at.room, at.invitee.id, { trigger: "question", questionId: at.questionId }, `question:${at.questionId}`);
}

/**
 * Only a visit that counted as an open, and was not a preview link's (`visits.quiet`), may have finished
 * the room; the job checks that it did.
 */
export async function afterVisit(tx: DbOrTx, visit: VisitRow, room: RoomRow): Promise<boolean> {
  if (!visit.openedAt || visit.quiet || !visit.endedAt) return false;
  // Keyed by its end too: a visit a return reopens ends again, and may finish the room only then.
  return queue(tx, room, visit.inviteeId, { trigger: "finished", visitId: visit.id }, `finished:${visit.id}:${visit.endedAt.getTime()}`);
}

export async function secondsRead(db: DbOrTx, room: Pick<RoomRow, "id" | "organisationId">, inviteeId: string): Promise<Map<string, number>> {
  const rows = await db
    .select({ key: visitItems.itemKey, seconds: sql<number>`sum(${visitItems.seconds})` })
    .from(visitItems)
    .innerJoin(visits, eq(visits.id, visitItems.visitId))
    .where(and(eq(visits.organisationId, room.organisationId), eq(visits.roomId, room.id), eq(visits.inviteeId, inviteeId)))
    .groupBy(visitItems.itemKey);
  return new Map(rows.map((r) => [r.key, Number(r.seconds)]));
}

/** The items the room shows this reader now (served, or a reference the gate lets through), in the room's order. */
export async function shownItems(db: DbOrTx, room: RoomRow, reader: { id: string; email: string }): Promise<Array<{ id: string; title: string }>> {
  const sources = await sourceSpaceIds(db, room);
  const out: Array<{ id: string; title: string }> = [];
  for (const item of await liveItems(db, room)) {
    const view = await itemView(db, room, reader, item, sources);
    if (view.state === "open" || view.state === "reference") out.push({ id: item.id, title: item.title });
  }
  return out;
}

/** Whether the reader has read every item the room shows them, each for at least `REACHED_SECONDS`. */
export async function finishedRoom(db: DbOrTx, room: RoomRow, reader: { id: string; email: string }): Promise<boolean> {
  const shown = await shownItems(db, room, reader);
  if (!shown.length) return false;
  const read = await secondsRead(db, room, reader.id);
  return shown.every((i) => (read.get(i.id) ?? 0) >= REACHED_SECONDS);
}

export async function inQuietPeriod(db: DbOrTx, inviteeId: string, hours: number, now: Date): Promise<boolean> {
  if (hours <= 0) return false;
  const since = new Date(now.getTime() - hours * 3_600_000);
  const [hit] = await db.select({ id: brainFollowups.id }).from(brainFollowups).where(and(eq(brainFollowups.inviteeId, inviteeId), gt(brainFollowups.createdAt, since))).limit(1);
  return !!hit;
}
