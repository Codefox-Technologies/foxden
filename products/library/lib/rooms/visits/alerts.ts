/**
 * A first open is told once, guarded by `invitees.alerted_at`, and only past the threshold: a link scanner
 * that loads the page and leaves is not a reader. A question goes out however little was read. A preview
 * link is counted and never alerted.
 */
import { and, eq, isNull, sql } from "drizzle-orm";
import { env, slack, visitSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { inboxNotices, invitees, visits, type AlertKind } from "@/lib/db/schema";
import { notify } from "@/lib/notifications/notify";
import { afterQuestion } from "@/lib/brain/followup/trigger";
import { queueFennecQuestion } from "@/lib/integrations/fennec/questions";
import { queueFennecVisit, queueFennecVisitById } from "@/lib/integrations/fennec/visits";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import type { InviteeRow } from "@/lib/rooms/invitees";
import type { RoomRow } from "@/lib/rooms/rooms";
import { emitRoomOpened } from "@/lib/suite-events/rooms";
import { HOME_KEY } from "./track";
import { itemTitles, visitSummary, where } from "./words";

type VisitRow = typeof visits.$inferSelect;

const PREVIEW = "a preview link: never alerted";
export const tooShort = (seconds: number) => `under ${seconds} s of reading: no alert`;

/** The old room's preview link: an invitee whose role is "preview" is counted and never alerted. */
export const isPreview = (invitee: Pick<InviteeRow, "role">) => (invitee.role ?? "").trim().toLowerCase() === "preview";

const slackSafe = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const activityHref = (room: Pick<RoomRow, "id">, anchor = "") => `/rooms/${room.id}/activity${anchor}`;
const who = (invitee: Pick<InviteeRow, "name" | "company">, room: Pick<RoomRow, "preparedFor">) => {
  const company = invitee.company ?? room.preparedFor;
  return company ? `*${slackSafe(invitee.name)}* (${slackSafe(company)})` : `*${slackSafe(invitee.name)}*`;
};

/** One alert: the owner's inbox and mail, and the room's Slack channel when both halves of Slack are set. */
async function alert(tx: DbOrTx, room: RoomRow, kind: AlertKind, a: { title: string; body: string; slack: string; href: string; actorName: string; groupKey?: string; dedupeKey: string; at: Date }): Promise<void> {
  if (!room.alertKinds.includes(kind)) return;
  await notify(tx, [
    {
      organisationId: room.organisationId,
      userId: room.ownerId,
      kind: `room.${kind}`,
      title: a.title,
      body: a.body,
      href: a.href,
      actorName: a.actorName,
      roomId: room.id,
      groupKey: a.groupKey,
    },
  ]);
  if (slack() && room.slackChannel) {
    const link = `${env().BASE_URL.replace(/\/+$/, "")}${a.href}`;
    await enqueueDelivery(tx, "library.deliver.slack.room-alert", { organisationId: room.organisationId, roomId: room.id, text: `${a.slack} <${link}|Activity>`, at: a.at.toISOString() }, { idempotencyKey: `room-alert:slack:${room.id}:${a.dedupeKey}` });
  }
}

/** A visit has passed the room's threshold: it counts as an open, and its owner is told once. */
export async function visitOpened(tx: DbOrTx, at: { room: RoomRow; invitee: InviteeRow; visit: VisitRow; now: Date }): Promise<void> {
  const { room, invitee, visit, now } = at;
  await tx.update(visits).set({ openedAt: now, progressAt: now }).where(eq(visits.id, visit.id));
  await queueFennecVisit(tx, { room, invitee, visitId: visit.id, now });
  if (isPreview(invitee)) {
    await tx.update(visits).set({ quiet: PREVIEW }).where(eq(visits.id, visit.id));
    return;
  }
  await emitRoomOpened(tx, { room, inviteeId: invitee.id, visitId: visit.id, now });
  const first = await tx.update(invitees).set({ alertedAt: now }).where(and(eq(invitees.id, invitee.id), isNull(invitees.alertedAt))).returning({ id: invitees.id });
  const kind: AlertKind = first.length ? "opened" : "reading";
  const titles = await itemTitles(tx, room.organisationId, [visit.firstItem ?? HOME_KEY]);
  const start = titles.get(visit.firstItem ?? HOME_KEY) ?? "an item";
  await alert(tx, room, kind, {
    title: kind === "opened" ? `${invitee.name} opened ${room.name} for the first time` : `${invitee.name} is reading ${room.name}`,
    body: `Starting on ${start}.`,
    slack: kind === "opened" ? `${who(invitee, room)} opened *${slackSafe(room.name)}* for the first time, starting on *${slackSafe(start)}*.` : `${who(invitee, room)} is reading *${slackSafe(room.name)}* now, starting on *${slackSafe(start)}*.`,
    href: activityHref(room),
    actorName: invitee.name,
    groupKey: `visit:${visit.id}`,
    dedupeKey: `visit:${visit.id}`,
    at: now,
  });
}

/** A question: kept, and its owner told however little was read (a preview link's is kept and not told). */
export async function questionAsked(tx: DbOrTx, at: { room: RoomRow; invitee: InviteeRow; visitId: string; questionId: string; text: string; item: string; part: string | null; now: Date }): Promise<void> {
  const { room, invitee, now } = at;
  await queueFennecQuestion(tx, { room, invitee, visitId: at.visitId, questionId: at.questionId, now });
  if (isPreview(invitee)) return;
  await afterQuestion(tx, { room, invitee, questionId: at.questionId });
  const on = where(at.item, at.part);
  await alert(tx, room, "question", {
    title: `${invitee.name} asked a question in ${room.name}`,
    // No time in the words: the bell says when, through the suite's formatter, and the mail is dated.
    body: `"${at.text}"\n\nAsked on ${on}. Reply to ${invitee.email}.`,
    slack: `${who(invitee, room)} asked on *${slackSafe(on)}*:\n>${slackSafe(at.text).replace(/\n/g, "\n>")}\nReply to ${slackSafe(invitee.email)}.`,
    href: activityHref(room, `#q-${at.questionId}`),
    actorName: invitee.name,
    dedupeKey: `question:${at.questionId}`,
    at: now,
  });
}

/** None when its owner cleared it: a cleared notice stays cleared. */
export async function visitProgress(tx: DbOrTx, visitId: string, now: Date): Promise<number> {
  await tx.update(visits).set({ progressAt: now }).where(eq(visits.id, visitId));
  await queueFennecVisitById(tx, visitId, now);
  const summary = await visitSummary(tx, visitId, visitSettings().timeZone);
  if (!summary) return 0;
  const [visit] = await tx.select({ endedAt: visits.endedAt }).from(visits).where(eq(visits.id, visitId));
  const body = summary.lines.join("\n").slice(0, 2000);
  // The notice carries the visit as its group key (a notice cleared by its owner stays cleared, and that is no error).
  const rows = await tx
    .update(inboxNotices)
    .set({
      body,
      // "Is reading" stops being true when the visit ends; a first open stays the news it was.
      ...(visit?.endedAt ? { title: sql`replace(${inboxNotices.title}, ' is reading ', ' read ')` } : {}),
    })
    .where(eq(inboxNotices.groupKey, `visit:${visitId}`))
    .returning({ id: inboxNotices.id });
  return rows.length;
}
