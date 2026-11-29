/**
 * A room's own mail (design §11.3): an invitee's invitation, and the verification codes its visitors ask
 * for (on every visit, or to invite themselves). Kinds `library.deliver.email.room-invite` and
 * `.room-code`, sent through Resend while `email()` is set (lib/outsiders/email.ts), the job's id as the
 * idempotency key.
 *
 * And its alerts to its owner: `library.deliver.email.room-alert` (a first open, someone
 * reading now, a question, under the owner's choices) and `library.deliver.slack.room-alert` (the same, to
 * the room's channel, while `SLACK_BOT_TOKEN` is set and the room names one). An alert first tried longer
 * than `LIBRARY_ROOM_ALERT_STALE_HOURS` after it happened (the lane was off) is dropped, not sent late as
 * news; one already retrying is late, not stale. When one alert gets through after failures, every alert
 * of its kind waiting on a backoff is tried at once, as the old room did: the service is back. And on the
 * lane's schedule, the visits' sweep (lib/rooms/visits/sweep.ts): visits that are over are ended, and what
 * a room's retention no longer keeps is removed.
 *
 * As a share's mail: what must not lie readable in the queue (a link's token, a code) arrives sealed and
 * is opened only here; a mail whose reason has gone (an invitee revoked or given a new link, a code used
 * or expired, a room closed) is not sent.
 */
import { formatDate } from "@codefox/shared/format";
import { postSlackMessage } from "@codefox/shared/integrations/slack";
import { and, eq, sql } from "drizzle-orm";
import { env, shareSettings, slack, visitSettings } from "@/lib/config/env";
import type { Db } from "@/lib/db/client";
import { invitees, roomQuestions, roomReplies, rooms, shareCodes, users } from "@/lib/db/schema";
import { alertMail, codeMail, roomAnswerMail, roomInviteMail, sendMail, type Mail } from "@/lib/outsiders/email";
import { endVisits, pruneVisits, sweepNote } from "@/lib/rooms/visits/sweep";
import { openFromMail } from "@/lib/outsiders/secrets";
import { tokenHash } from "@/lib/rooms/aliases";
import { organisationName, ownerOf, roomIsOut, roomLink, visitorRoomLink } from "@/lib/rooms/rooms";
import { roomClosed } from "@/lib/rooms/visitor";
import { contentsLine } from "@/lib/rooms/builder";
import { fillText, readerFields } from "@/lib/rooms/reader";
import type { DeliveryHandlers, DeliveryJob } from "../jobs";

const str = (v: unknown) => (typeof v === "string" ? v : "");

function opened(sealed: unknown, what: string): string | null {
  try {
    return openFromMail(str(sealed));
  } catch {
    console.error(`[deliver] rooms: a sealed ${what} did not open (the app's secret changed?), so it is not sent`);
    return null;
  }
}

/** Slack's Web API. */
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

/** Whether the room a job names was deleted since it was queued (0044): then nothing about it is sent. */
async function deleted(db: Db, organisationId: string, roomId: unknown): Promise<boolean> {
  if (typeof roomId !== "string" || !roomId) return false;
  const [room] = await db.select({ deletedAt: rooms.deletedAt }).from(rooms).where(and(eq(rooms.organisationId, organisationId), eq(rooms.id, roomId)));
  return !!room?.deletedAt;
}

export function roomHandlers(opts: { apiUrl?: string; slackUrl?: string } = {}): DeliveryHandlers {
  const send = (mail: Mail, jobId: string) => sendMail(mail, { apiUrl: opts.apiUrl, idempotencyKey: jobId });

  const invite: DeliveryJob = async (payload, { db, job }) => {
    const organisationId = str(payload.organisationId);
    const [row] = await db
      .select({ invitee: invitees, room: rooms, inviter: users.name, inviterEmail: users.email })
      .from(invitees)
      .innerJoin(rooms, and(eq(rooms.organisationId, invitees.organisationId), eq(rooms.id, invitees.roomId)))
      .innerJoin(users, and(eq(users.organisationId, rooms.organisationId), eq(users.id, rooms.ownerId)))
      .where(and(eq(invitees.id, str(payload.inviteeId)), eq(invitees.organisationId, organisationId)));
    if (!row || row.invitee.revokedAt || row.room.deletedAt || !roomIsOut(row.room) || roomClosed(row.room, new Date())) return;
    const token = opened(payload.sealed, "room link");
    // A link made again since this mail was queued: the old one no longer opens, so it is not sent.
    if (!token || tokenHash(token) !== row.invitee.tokenHash) return;
    await send(
      roomInviteMail({
        to: row.invitee.email,
        inviter: row.invitee.selfInvited ? await organisationName(db, organisationId) : row.inviter,
        room: row.room.name,
        organisation: await organisationName(db, organisationId),
        link: roomLink(token),
        verify: row.room.verifyEveryVisit,
        expires: row.room.expiresAt ? formatDate(row.room.expiresAt) : null,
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

  const alert: DeliveryJob = async (payload, { db, job }) => {
    if (stale(payload, job.attempts)) return void console.info(`[deliver] rooms: an alert from ${str(payload.at)} was first tried too late to be news, so it is not sent`);
    const organisationId = str(payload.organisationId);
    const [user] = await db.select().from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, str(payload.userId))));
    if (!user || user.deactivatedAt || (await deleted(db, organisationId, payload.roomId))) return;
    const link = `${env().BASE_URL.replace(/\/+$/, "")}${str(payload.href)}`;
    await send(alertMail({ to: user.email, title: str(payload.title), body: typeof payload.body === "string" ? payload.body : null, link, organisation: await organisationName(db, organisationId) }), job.id);
    await cameBack(db, job.kind);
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
      "library.deliver.email.room-alert": alert,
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
