/**
 * What a room tells its owner (design §9, §11.5, §11.6), in the transaction of the call
 * that causes it:
 *
 * - **A first open:** the first visit of an invitee ever to pass the room's threshold
 *   (`LIBRARY_ROOM_ALERT_AFTER_SECONDS` of reading), once, guarded by `invitees.alerted_at` as the old room
 *   guarded it. A link scanner that loads the page and leaves is not a reader, so nothing goes out before.
 * - **Reading now:** every later visit, once, when it passes the same threshold.
 * - **A question:** a human act, so it goes out however little was read.
 *
 * Each goes to the owner's inbox and by mail at once (lib/notifications/notify.ts, under their choices),
 * and to the room's Slack channel while the operator has a bot token and the room names a channel. The room
 * chooses which kinds it sends (`rooms.alert_kinds`). A preview link (an invitee whose role is "preview",
 * the owner's own look, as in the old room) is counted and never alerted. The visit's inbox entry is then
 * kept current with its progress (`visitProgress`), at most every `LIBRARY_ROOM_PROGRESS_MINUTES`, and
 * summarised when the visit ends. A room linked to a Fennec deal sends the visit to the deal's timeline at
 * the same moments, and each question as a task there (lib/integrations/fennec/visits.ts, questions.ts). A question
 * also queues the brain's draft of its answer, where follow-up drafts run (lib/brain/followup/trigger.ts).
 */
import { and, eq, inArray, isNull } from "drizzle-orm";
import { env, slack, visitSettings } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { invitees, notifications, visits, type AlertKind } from "@/lib/db/schema";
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

export const PREVIEW = "a preview link: never alerted";
export const tooShort = (seconds: number) => `under ${seconds} s of reading: no alert`;

/** The old room's preview link: an invitee whose role is "preview" is counted and never alerted. */
export const isPreview = (invitee: Pick<InviteeRow, "role">) => (invitee.role ?? "").trim().toLowerCase() === "preview";

/** Slack's mrkdwn treats these three as markup. */
const slackSafe = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

const activityHref = (room: Pick<RoomRow, "id">, anchor = "") => `/rooms/${room.id}/activity${anchor}`;
const who = (invitee: Pick<InviteeRow, "name" | "company">, room: Pick<RoomRow, "preparedFor">) => {
  const company = invitee.company ?? room.preparedFor;
  return company ? `*${slackSafe(invitee.name)}* (${slackSafe(company)})` : `*${slackSafe(invitee.name)}*`;
};

/** One alert: the owner's inbox and mail, and the room's Slack channel when both halves of Slack are set. */
async function alert(tx: DbOrTx, room: RoomRow, kind: AlertKind, a: { title: string; body: string; slack: string; href: string; actorName: string; visitId?: string; questionId?: string; dedupeKey: string; at: Date }): Promise<void> {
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
      context: room.name,
      roomId: room.id,
      visitId: a.visitId,
      questionId: a.questionId,
      dedupeKey: a.dedupeKey,
      at: a.at,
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
    visitId: visit.id,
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
    // No time in the words: the bell says when, through the suite's formatter, and the mail is dated (rooms redesign §1).
    body: `"${at.text}"\n\nAsked on ${on}. Reply to ${invitee.email}.`,
    slack: `${who(invitee, room)} asked on *${slackSafe(on)}*:\n>${slackSafe(at.text).replace(/\n/g, "\n>")}\nReply to ${slackSafe(invitee.email)}.`,
    href: activityHref(room, `#q-${at.questionId}`),
    actorName: invitee.name,
    questionId: at.questionId,
    dedupeKey: `question:${at.questionId}`,
    at: now,
  });
}

/**
 * The visit's inbox entry rewritten with where it stands: "reading now" while it runs, its summary once it
 * ends. Answers how many entries were rewritten (none when its owner cleared it: a cleared entry stays
 * cleared, and that is no error).
 */
export async function visitProgress(tx: DbOrTx, visitId: string, now: Date): Promise<number> {
  await tx.update(visits).set({ progressAt: now }).where(eq(visits.id, visitId));
  await queueFennecVisitById(tx, visitId, now);
  const summary = await visitSummary(tx, visitId, visitSettings().timeZone);
  if (!summary) return 0;
  const [visit] = await tx.select({ endedAt: visits.endedAt }).from(visits).where(eq(visits.id, visitId));
  const body = summary.lines.join("\n").slice(0, 2000);
  const rows = await tx
    .update(notifications)
    .set({ body, updatedAt: now })
    .where(and(eq(notifications.visitId, visitId), inArray(notifications.kind, ["room.opened", "room.reading"])))
    .returning({ id: notifications.id, kind: notifications.kind, title: notifications.title });
  // "Is reading" stops being true when the visit ends; a first open stays the news it was.
  if (visit?.endedAt) for (const r of rows) if (r.kind === "room.reading") await tx.update(notifications).set({ title: r.title.replace(/ is reading /, " read ") }).where(eq(notifications.id, r.id));
  return rows.length;
}
