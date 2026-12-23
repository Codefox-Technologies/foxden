/**
 * A link's token or a code arrives sealed and is opened only here. A mail whose reason has gone (an
 * invitee revoked, a code used or expired, a room closed) is not sent. An alert first tried after
 * `LIBRARY_ROOM_ALERT_STALE_HOURS` is dropped; one already retrying is late, not stale.
 */
import { postSlackMessage } from "@codefox/shared/integrations/slack";
import { and, eq, isNull, sql } from "drizzle-orm";
import { shareSettings, slack, visitSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { invitees, roomQuestions, roomReplies, rooms, shareCodes, users } from "@/lib/db/schema";
import { notify } from "@/lib/notifications/notify";
import { codeMail, roomAnswerMail, roomInviteMail, sendMail, type Mail } from "@/lib/outsiders/email";
import { endVisits, pruneVisits, sweepNote } from "@/lib/rooms/visits/sweep";
import { openFromMail } from "@/lib/outsiders/secrets";
import { tokenHash } from "@/lib/rooms/aliases";
import { closingDayWords, closingZone } from "@/lib/rooms/closing";
import { organisationName, ownerOf, roomIsOut, roomLink, visitorRoomLink } from "@/lib/rooms/rooms";
import { asksCode, roomClosed } from "@/lib/rooms/visitor";
import { contentsLine } from "@/lib/rooms/builder";
import { fillText, readerFields } from "@/lib/rooms/reader";
import type { DeliveryContext, DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

function opened(sealed: unknown, what: string): string | null {
  try {
    return openFromMail(str(sealed));
  } catch {
    console.error(`[deliver] rooms: a sealed ${what} did not open (the app's secret changed?), so it is not sent`);
    return null;
  }
}

export const SLACK_API = "https://slack.com";

/** Posts one line to a channel, or throws to be tried again (Slack answers 200 with `ok: false` for most failures). */
export async function postToSlack(m: { token: string; channel: string; text: string }, apiUrl = SLACK_API): Promise<void> {
  const out = await postSlackMessage({ token: m.token, channel: m.channel, message: { text: m.text }, origin: apiUrl, timeoutMs: 15_000, tsOptional: true });
  if (out.kind === "ok") return;
  throw new Error(`slack answered ${out.kind}: ${out.kind === "rate_limited" ? "rate_limited" : out.code}`);
}

/** A job first tried long after the event it tells of: the lane was off, and it is no longer news. */
const stale = (payload: Record<string, unknown>, attempts: number) => attempts <= 1 && Date.now() - Date.parse(str(payload.at)) > visitSettings().alertStaleMs;

/** One alert got through after failures: the service is back, so every one of its kind waiting on a backoff is tried now. */
async function cameBack(db: Db, kind: string): Promise<void> {
  await db.execute(sql`UPDATE job_outbox SET run_at = now() WHERE kind = ${kind} AND status = 'failed' AND run_at > now()`);
}

/** One sent again since has a mail of its own, whose outcome is the one that counts. */
async function invitationFailed(payload: Record<string, unknown>, { db, job }: DeliveryContext): Promise<void> {
  const organisationId = str(payload.organisationId);
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(invitees)
      .set({ sentAt: null })
      .where(
        and(
          eq(invitees.id, str(payload.inviteeId)),
          eq(invitees.organisationId, organisationId),
          isNull(invitees.revokedAt),
          sql`NOT EXISTS (SELECT 1 FROM job_outbox later, job_outbox this
                           WHERE this.id = ${job.id} AND later.kind = this.kind AND later.created_at > this.created_at
                             AND later.payload ->> 'inviteeId' = ${str(payload.inviteeId)})`,
        ),
      )
      .returning({ roomId: invitees.roomId, name: invitees.name, email: invitees.email, invitedBy: invitees.invitedBy });
    if (!row) return;
    const [room] = await tx.select({ name: rooms.name, ownerId: rooms.ownerId }).from(rooms).where(and(eq(rooms.organisationId, organisationId), eq(rooms.id, row.roomId)));
    if (!room) return;
    await notify(
      tx,
      [...new Set([room.ownerId, row.invitedBy ?? room.ownerId])].map((userId) => ({
        organisationId,
        userId,
        kind: "room.invitation-failed",
        title: `${row.name}'s invitation to ${room.name} did not go out`,
        body: `The mail to ${row.email} could not be sent. Check the address, then send it again or copy their link.`,
        href: `/rooms/${row.roomId}#people`,
        roomId: row.roomId,
      })),
    );
  });
}

export function roomHandlers(opts: { apiUrl?: string; slackUrl?: string } = {}): DeliveryHandlers {
  const send = (mail: Mail, jobId: string) => sendMail(mail, { apiUrl: opts.apiUrl, idempotencyKey: jobId });

  const invite: DeliveryJob = async (payload, ctx) => {
    try {
      await sendInvite(payload, ctx);
    } catch (err) {
      if (ctx.lastAttempt) await invitationFailed(payload, ctx);
      throw err;
    }
  };

  const sendInvite: DeliveryJob = async (payload, ctx) => {
    const { db, job } = ctx;
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ invitee: invitees, room: rooms, inviter: users.name, inviterEmail: users.email })
      .from(invitees)
      .innerJoin(rooms, and(eq(rooms.organisationId, invitees.organisationId), eq(rooms.id, invitees.roomId)))
      .innerJoin(users, and(eq(users.organisationId, rooms.organisationId), eq(users.id, rooms.ownerId)))
      .where(and(eq(invitees.id, str(payload.inviteeId)), eq(invitees.organisationId, organisationId)));
    if (!row || row.invitee.revokedAt || row.room.deletedAt || !roomIsOut(row.room) || roomClosed(row.room, new Date())) return;
    const token = opened(payload.sealed, "room link");
    if (!token) return invitationFailed(payload, ctx);
    // A link made again since this mail was queued: the old one no longer opens, so it is not sent.
    if (tokenHash(token) !== row.invitee.tokenHash) return;
    await send(
      roomInviteMail({
        to: row.invitee.email,
        inviter: row.invitee.selfInvited ? await organisationName(db, organisationId) : row.inviter,
        room: row.room.name,
        organisation: await organisationName(db, organisationId),
        link: roomLink(token),
        // Mail is set up: this is it going out. So the link asks as asksCode says with mail on.
        code: row.room.verifyEveryVisit ? "each-visit" : asksCode(row.room, row.invitee, true) ? "first-visit" : null,
        expires: row.room.expiresAt ? closingDayWords(row.room.expiresAt, await closingZone(db, organisationId)) : null,
        // Rooms redesign §6: the welcome note as their arrival card says it, what is in the room, and replies to its contact.
        welcome: row.room.welcomeNote ? fillText(row.room.welcomeNote, readerFields(row.invitee, row.room.preparedFor)) : null,
        contents: (await contentsLine(db, row.room, row.inviter.split(/\s+/)[0] ?? row.inviter)).line,
        replyTo: row.room.contactEmail ?? row.inviterEmail,
      }),
      job.id,
    );
  };

  // An answer to a visitor's question (0045): to the person who asked, while their link is live and the room is.
  // Someone never sent an invitation (in by the room's link) is given the room's link back to it.
  const answer: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ reply: roomReplies, question: roomQuestions, invitee: invitees, room: rooms, author: users.name })
      .from(roomReplies)
      .innerJoin(roomQuestions, and(eq(roomQuestions.organisationId, roomReplies.organisationId), eq(roomQuestions.id, roomReplies.questionId)))
      .innerJoin(invitees, and(eq(invitees.organisationId, roomQuestions.organisationId), eq(invitees.id, roomQuestions.inviteeId)))
      .innerJoin(rooms, and(eq(rooms.organisationId, roomReplies.organisationId), eq(rooms.id, roomReplies.roomId)))
      .innerJoin(users, and(eq(users.organisationId, roomReplies.organisationId), eq(users.id, roomReplies.authorId)))
      .where(and(eq(roomReplies.id, str(payload.replyId)), eq(roomReplies.organisationId, organisationId)));
    if (!row || row.invitee.revokedAt || row.room.deletedAt) return;
    const organisation = await organisationName(db, organisationId);
    const contact = row.room.contactEmail ?? (await ownerOf(db, row.room))?.email ?? null;
    await send(roomAnswerMail({ to: row.invitee.email, author: row.author, room: row.room.name, organisation, question: row.question.body, answer: row.reply.body, replyTo: contact, link: row.invitee.sentAt ? null : visitorRoomLink(row.room) }), job.id);
  };

  const code: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ email: shareCodes.email, usedAt: shareCodes.usedAt, expiresAt: shareCodes.expiresAt, room: rooms.name, deletedAt: rooms.deletedAt })
      .from(shareCodes)
      .innerJoin(rooms, and(eq(rooms.organisationId, shareCodes.organisationId), eq(rooms.id, shareCodes.roomId)))
      .where(and(eq(shareCodes.id, str(payload.codeId)), eq(shareCodes.organisationId, organisationId)));
    if (!row || row.usedAt || row.deletedAt || row.expiresAt <= new Date()) return;
    const value = opened(payload.sealed, "code");
    if (!value) return;
    await send(codeMail({ to: row.email, code: value, title: row.room, organisation: await organisationName(db, organisationId), minutes: Math.round(shareSettings().codeTtlMs / 60_000) }), job.id);
  };

  const slackAlert: DeliveryJob = async (payload, { db, job }) => {
    const config = slack();
    if (!config) return;
    if (stale(payload, job.attempts)) return void console.info(`[deliver] rooms: a Slack alert from ${str(payload.at)} was first tried too late to be news, so it is not sent`);
    const [room] = await db.select({ channel: rooms.slackChannel, deletedAt: rooms.deletedAt }).from(rooms).where(and(eq(rooms.organisationId, str(payload.organisationId)), eq(rooms.id, str(payload.roomId))));
    // A room that has since stopped naming a channel, or was deleted, sends nothing.
    if (!room?.channel || room.deletedAt) return;
    await postToSlack({ token: config.token, channel: room.channel, text: str(payload.text) }, opts.slackUrl);
    await cameBack(db, job.kind);
  };

  return {
    jobs: {
      "library.deliver.email.room-invite": invite,
      "library.deliver.email.room-answer": answer,
      "library.deliver.email.room-code": code,
      "library.deliver.slack.room-alert": slackAlert,
    },
    periodic: [
      {
        name: "rooms.visits",
        everyMs: 60_000,
        run: async (db) => {
          const note = sweepNote(await endVisits(db), 0);
          if (note) console.info(note);
        },
      },
      {
        name: "rooms.retention",
        everyMs: 3_600_000,
        run: async (db) => {
          const note = sweepNote(0, await pruneVisits(db));
          if (note) console.info(note);
        },
      },
    ],
  };
}

const handlers = roomHandlers();
export const jobs: DeliveryHandlers["jobs"] = handlers.jobs;
export const periodic: DeliveryHandlers["periodic"] = handlers.periodic;
