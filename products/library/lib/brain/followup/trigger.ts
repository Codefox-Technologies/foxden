/**
 * When the brain drafts a follow-up (B5). Hung where a room already tells its owner what happened
 * (lib/rooms/visits/alerts.ts and the sweep that ends visits), so it reuses the room's own record and adds no tracker:
 *
 * - **A question,** a human act, however little was read (`questionAsked`, after its preview check).
 * - **A visit that finishes the room:** when a visit that counted as an open ends (the room's threshold,
 *   `LIBRARY_ROOM_ALERT_AFTER_SECONDS`, so a scanner is never a reader), and by then the reader has read every item the
 *   room shows them, each for at least `REACHED_SECONDS`, over all their visits.
 * - **A person asking,** on the room's Activity tab or over MCP (lib/brain/followup/outcome.ts): never held back.
 *
 * Each is queued in the transaction of what caused it, keyed by it, only while follow-up drafts run in the room's space
 * (the organisation's and the space's switches, and AI on) and the trigger is one the admin keeps (`onQuestion`,
 * `onFinished`). A preview link never triggers one. The job (`library.deliver.brain.followup`) decides the rest when it
 * runs: whether the reader really finished, and the quiet period (`quietHours`, 24 by default: at most one draft a reader
 * on its own in that time).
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

export type FollowupCause = { trigger: "question"; questionId: string } | { trigger: "finished"; visitId: string };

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
 * A visit ended. Only one that counted as an open, and was not a preview link's (`visits.quiet` says why nothing about
 * a visit went out), may have finished the room; the job checks that it did.
 */
export async function afterVisit(tx: DbOrTx, visit: VisitRow, room: RoomRow): Promise<boolean> {
  if (!visit.openedAt || visit.quiet || !visit.endedAt) return false;
  // Keyed by its end too: a visit a return reopens ends again, and may finish the room only then.
  return queue(tx, room, visit.inviteeId, { trigger: "finished", visitId: visit.id }, `finished:${visit.id}:${visit.endedAt.getTime()}`);
}

/** Seconds read per item key, over every visit this reader made to the room. */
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

/** Whether a draft was made for this reader within the quiet period. */
export async function inQuietPeriod(db: DbOrTx, inviteeId: string, hours: number, now: Date): Promise<boolean> {
  if (hours <= 0) return false;
  const since = new Date(now.getTime() - hours * 3_600_000);
  const [hit] = await db.select({ id: brainFollowups.id }).from(brainFollowups).where(and(eq(brainFollowups.inviteeId, inviteeId), gt(brainFollowups.createdAt, since))).limit(1);
  return !!hit;
}
