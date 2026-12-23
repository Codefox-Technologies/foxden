import { and, asc, eq, gt, isNull, or, sql } from "drizzle-orm";
import { originFor } from "@codefox/shared/apps/registry.ts";
import {
  ARCTIC_BOOKING_PAGE_PATH,
  ARCTIC_NEW_BOOKING_LINK_PATH,
  BOOKING_LINK_REF_PARAM,
  FENNEC_BOOKING_REF_PREFIX,
  type ArcticBookingLinks,
  type FennecBooking,
  type FennecBookingGuest,
} from "@codefox/shared/contracts/arctic-fennec.ts";
import type { Peer } from "@codefox/shared/contracts/peer.ts";
import { bookingLinks } from "@codefox/shared/suite/app-messages.ts";
import { askPeer } from "@codefox/shared/suite/call.ts";
import { readResponseBookingRef } from "@codefox/shared/contracts/response-booking.ts";
import { deriveToken, safeEqual } from "@/common/crypto";
import { normalizeEmail } from "@/common/normalize";
import { arcticWebhookSecrets, env } from "@/config/env";
import type { DbOrTx } from "@/db/client";
import { activities, contacts, deals, leads, tasks } from "@/db/schema";
import { ARCTIC_BOOKING_SOURCE } from "@/modules/activities/sources";
import { recordActivity } from "@/modules/activities/service";
import { openDealForContact } from "@/modules/deals/contacts";
import { meetingWhen } from "@/modules/leads/calendar-status";
import { activeUserByEmail } from "@/modules/leads/meeting-moves";
import { dismissTask, restoreTask } from "@/modules/tasks/service";
import { sourceRecordsRepo } from "@/modules/source-records/repository";
import { findRecordFromPampasResponse } from "@/modules/source-records/service";

/**
 * A meeting offered from a record and booked in Arctic (`@codefox/shared/contracts/arctic-fennec.ts`): the person's own
 * booking link with a reference naming the record and the customer, and the booking on the timeline from the moment it
 * is made. The booking is one `meeting` activity dated when the meeting starts, so every reader of the timeline already
 * knows it is still to come; it moves with the meeting, and a cancelled one becomes a line saying so. Arctic's own entry
 * takes its place once the meeting is held (`processRecallMeeting`), and a calendar sync adds no second one.
 */

export type BookingRecord = { kind: "lead" | "deal" | "contact"; id: string };
const KIND_LETTER = { lead: "l", deal: "d", contact: "c" } as const;
const REF = /^fnc\.([ldc])\.([A-Za-z0-9_-]{1,60})\.([A-Za-z0-9_-]{1,60})\.([A-Za-z0-9_-]{43})$/;

const sealOf = (letter: string, recordId: string, contactId: string) => deriveToken(`${letter}.${recordId}.${contactId}`, "booking-ref");

/** A record's own reference for one customer. Signed, so nobody can make one that names somebody else. */
export function bookingRefFor(record: BookingRecord, contactId: string): string {
  const letter = KIND_LETTER[record.kind];
  return `${FENNEC_BOOKING_REF_PREFIX}${letter}.${record.id}.${contactId}.${sealOf(letter, record.id, contactId)}`;
}

/** What a reference names, or null for one Fennec did not make. */
export function readBookingRef(ref: string | null | undefined): { record: BookingRecord; contactId: string } | null {
  const parts = ref ? REF.exec(ref) : null;
  if (!parts) return null;
  const [, letter, recordId, contactId, seal] = parts as unknown as [string, "l" | "d" | "c", string, string, string];
  if (!safeEqual(seal, sealOf(letter, recordId, contactId))) return null;
  const kind = letter === "l" ? "lead" : letter === "d" ? "deal" : "contact";
  return { record: { kind, id: recordId }, contactId };
}

/**
 * What a reference names: one of ours, or one Pampas made for somebody who has just answered a form, by the lead that
 * response became. Null for neither; no `contactId` while the lead is still on its way here.
 */
async function madeFor(db: DbOrTx, ref: string | null | undefined): Promise<{ record: BookingRecord | null; contactId: string | null; answeredAForm: boolean } | null> {
  const own = readBookingRef(ref);
  if (own) return { ...own, answeredAForm: false };
  const responseId = readResponseBookingRef(ref, env().WEBSITE_WEBHOOK_SECRET);
  if (!responseId) return null;
  const found = await findRecordFromPampasResponse(sourceRecordsRepo(db), responseId);
  if (found?.kind !== "lead" && found?.kind !== "contact") return { record: null, contactId: null, answeredAForm: true };
  const record: BookingRecord = { kind: found.kind, id: found.id };
  return { record, contactId: await contactOf(db, record), answeredAForm: true };
}

/** Arctic, paired: its origin and the secret its meetings arrive with. Null while either is missing. */
export function arcticPeer(): Peer | null {
  const origin = originFor("recall", process.env);
  const secret = arcticWebhookSecrets()[0];
  return origin && secret ? { origin: origin.replace(/\/+$/, ""), secret } : null;
}

const liveContact = async (db: DbOrTx, id: string) =>
  (await db.select().from(contacts).where(and(eq(contacts.id, id), isNull(contacts.archivedAt))).limit(1))[0];

async function contactOf(db: DbOrTx, record: BookingRecord): Promise<string | null> {
  if (record.kind === "contact") return record.id;
  const table = record.kind === "lead" ? leads : deals;
  const [row] = await db.select({ contactId: table.contactId }).from(table).where(eq(table.id, record.id)).limit(1);
  return row?.contactId ?? null;
}

export interface BookingOffer {
  /**
   * `ready`: the links can be sent. `none`: they have no link yet. `calendar`: they have not connected a calendar people
   * can book into. `server`: this server has no calendar service. `silent`: Arctic did not answer.
   */
  state: "ready" | "none" | "calendar" | "server" | "silent";
  links: Array<{ url: string; title: string; durationMin: number }>;
  /** The customer the links are for: their first name, and their address when Fennec has one. */
  guest: { firstName: string; email: string | null };
  /** Where the person makes a link, or connects their calendar, in Arctic. */
  arcticUrl: string;
}

/** One member's own booking links, as Arctic has them now. Null: Arctic is not connected, or did not answer. */
export async function bookingLinksOf(email: string, fetchImpl?: typeof fetch): Promise<ArcticBookingLinks | null> {
  const peer = arcticPeer();
  const answer = peer && (await askPeer(bookingLinks, { email }, { from: "fennec", to: "recall", peer, timeoutMs: 5_000, fetchImpl }));
  return answer?.ok ? answer.data : null;
}

/** The booking links `user` can offer the customer on this record. Null: no such record, or Arctic is not connected. */
export async function offerMeeting(
  db: DbOrTx,
  user: { email: string },
  record: BookingRecord,
  fetchImpl?: typeof fetch,
): Promise<BookingOffer | null> {
  const peer = arcticPeer();
  const contactId = peer ? await contactOf(db, record) : null;
  const contact = contactId ? await liveContact(db, contactId) : null;
  if (!peer || !contact) return null;
  const answer = await bookingLinksOf(user.email, fetchImpl);
  const state = !answer ? "silent" : answer.state === "server" ? "server" : !answer.links.length ? "none" : answer.state;
  const ref = bookingRefFor(record, contact.id);
  return {
    state,
    links: !answer
      ? []
      : answer.links
          // A link is drawn and mailed: only ever one on Arctic's own origin.
          .filter((link) => new URL(link.url).origin === new URL(peer.origin).origin)
          .map((link) => {
            const url = new URL(link.url);
            url.searchParams.set(BOOKING_LINK_REF_PARAM, ref);
            return { ...link, url: url.href };
          }),
    guest: { firstName: contact.firstName, email: contact.email },
    arcticUrl: `${peer.origin}${state === "none" ? ARCTIC_NEW_BOOKING_LINK_PATH : ARCTIC_BOOKING_PAGE_PATH}`,
  };
}

/** Who a reference was made for, as Arctic's server asks when they book. Never sent to a browser. */
export async function guestOfBookingRef(db: DbOrTx, ref: string): Promise<FennecBookingGuest | null> {
  const made = await madeFor(db, ref);
  const contact = made?.contactId ? await liveContact(db, made.contactId) : null;
  const email = normalizeEmail(contact?.email);
  const name = contact ? `${contact.firstName} ${contact.lastName}`.trim().slice(0, 120) : "";
  return email && name ? { name, email } : null;
}

interface BookedPayload extends Record<string, unknown> {
  source: typeof ARCTIC_BOOKING_SOURCE;
  bookingId: string;
  title: string;
  startsAt: string;
  /** When it ends, under the name a synced invite keeps it. */
  end: string;
  movedFrom: string | null;
  cancelled: boolean;
  changedAt: string;
  /** The tasks to reply to their form that this booking answered: back again when it is cancelled. */
  answered?: string[];
}

/** Somebody who answered a form and booked has their reply: the task to write one goes. */
async function answerForm(tx: DbOrTx, contactId: string): Promise<string[]> {
  const open = await tx
    .select({ id: tasks.id })
    .from(tasks)
    .where(and(eq(tasks.contactId, contactId), eq(tasks.slaKind, "first_response"), isNull(tasks.completedAt), isNull(tasks.dismissedAt)));
  for (const { id } of open) await dismissTask(tx, id, null);
  return open.map((t) => t.id);
}

/**
 * Put a booking on the record it belongs to, as it stands now. The record its link was offered from while that
 * reference is ours; else the person Fennec has on the guest's address, and only when the host shares their meetings
 * (Fennec is read by the whole team). Answers false when it belongs to nobody here, and keeps nothing then.
 *
 * One entry per booking: a repeat changes nothing, and an older message never undoes a newer one. `onlyNew` is for a
 * message that says no more than that the booking was made.
 */
export async function fileBooking(tx: DbOrTx, booking: FennecBooking, opts: { onlyNew?: boolean } = {}): Promise<boolean> {
  await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext(${`arctic-booking:${booking.id}`}))`);
  const [entry] = await tx
    .select()
    .from(activities)
    .where(and(sql`${activities.payload}->>'source' = ${ARCTIC_BOOKING_SOURCE}`, sql`${activities.payload}->>'bookingId' = ${booking.id}`))
    .limit(1);
  const was = entry?.payload as BookedPayload | undefined;
  if (was && (opts.onlyNew || was.cancelled || was.changedAt >= booking.changedAt)) return true;

  if (!entry) {
    // Held and recorded: Arctic's own entry stands, and late news of the booking brings nothing back.
    const [held] = await tx
      .select({ id: activities.id })
      .from(activities)
      .where(and(sql`${activities.payload}->>'source' = 'recall'`, sql`${activities.payload}->>'bookingId' = ${booking.id}`))
      .limit(1);
    if (held) return true;
  }

  const hostName = booking.host.name ?? booking.host.email;
  const startsAt = new Date(booking.startsAt);
  const movedFrom = was && was.startsAt !== booking.startsAt ? was.startsAt : (was?.movedFrom ?? null);
  const payload: BookedPayload = {
    source: ARCTIC_BOOKING_SOURCE,
    bookingId: booking.id,
    title: booking.title,
    startsAt: booking.startsAt,
    end: booking.endsAt,
    movedFrom,
    cancelled: booking.status === "cancelled",
    changedAt: booking.changedAt,
    ...(was?.answered ? { answered: was.answered } : {}),
  };

  if (booking.status === "cancelled") {
    if (!entry) return false;
    const by = booking.cancelledBy === "guest" ? booking.guest.name : booking.cancelledBy === "host" ? hostName : null;
    // No longer a meeting to anybody who counts or lists them: a line saying what became of it, on the day it did.
    await tx
      .update(activities)
      .set({
        kind: "system",
        title: `${booking.title} on ${meetingWhen(startsAt)} was cancelled${by ? ` by ${by}` : ""}`,
        body: null,
        participants: null,
        durationMinutes: null,
        occurredAt: new Date(booking.changedAt),
        payload,
      })
      .where(eq(activities.id, entry.id));
    for (const id of was?.answered ?? []) await restoreTask(tx, id, null);
    return true;
  }

  const durationMinutes = Math.max(1, Math.round((Date.parse(booking.endsAt) - startsAt.getTime()) / 60_000));
  const body = [
    `Booked by ${booking.guest.name}.${movedFrom ? ` Moved from ${meetingWhen(new Date(movedFrom))}.` : ""}`,
    booking.note,
  ]
    .filter(Boolean)
    .join("\n\n");
  const facts = { title: `${booking.title} with ${hostName}`, body, durationMinutes, occurredAt: startsAt, payload };
  if (entry) {
    await tx.update(activities).set(facts).where(eq(activities.id, entry.id));
    return true;
  }

  const made = await madeFor(tx, booking.ref);
  const email = normalizeEmail(booking.guest.email);
  // A reference of ours whose person has gone (merged, archived) still says the meeting was offered here.
  const contact =
    (made?.contactId ? await liveContact(tx, made.contactId) : undefined) ??
    ((made || booking.shared) && email
      ? (await tx.select().from(contacts).where(and(eq(contacts.normalizedEmail, email), isNull(contacts.archivedAt))).limit(1))[0]
      : undefined);
  if (!contact) return false;
  const offeredOn =
    made?.record?.kind === "deal" ? (await tx.select({ id: deals.id }).from(deals).where(eq(deals.id, made.record.id)).limit(1))[0] : undefined;
  const deal = offeredOn ?? (await openDealForContact(tx, contact.id));
  const host = await activeUserByEmail(tx, booking.host.email);
  if (made?.answeredAForm) payload.answered = await answerForm(tx, contact.id);
  await recordActivity(tx, {
    kind: "meeting",
    subjectType: deal ? "deal" : "contact",
    subjectId: deal?.id ?? contact.id,
    contactId: contact.id,
    dealId: deal?.id ?? null,
    actorUserId: host?.id ?? null,
    participants: [booking.guest.name, hostName],
    ...facts,
  });
  return true;
}

/**
 * Arctic recorded a meeting that was booked: the booking's entry goes, whenever the call really started, and Arctic's own
 * takes its place on the same person and opportunity. By the booking's id, so a second booking beside it stays.
 */
export async function takeHeldBooking(tx: DbOrTx, bookingId: string): Promise<{ contactId: string | null; dealId: string | null } | null> {
  const [held] = await tx
    .delete(activities)
    .where(and(sql`${activities.payload}->>'source' = ${ARCTIC_BOOKING_SOURCE}`, sql`${activities.payload}->>'bookingId' = ${bookingId}`))
    .returning({ contactId: activities.contactId, dealId: activities.dealId });
  return held ?? null;
}

/**
 * The next meetings with a person, or on an opportunity, soonest first: the ones still to come on its timeline, however
 * Fennec heard of them (a booking, a connected calendar, one logged by hand). One with an opportunity's contact that
 * belongs to no opportunity counts as its.
 */
export async function nextMeetings(db: DbOrTx, of: { contactId: string; dealId?: string }, limit = 10, now = new Date()) {
  const theirs = eq(activities.contactId, of.contactId);
  return db
    .select({ id: activities.id, title: activities.title, at: activities.occurredAt, payload: activities.payload })
    .from(activities)
    .where(
      and(
        eq(activities.kind, "meeting"),
        gt(activities.occurredAt, now),
        of.dealId ? or(eq(activities.dealId, of.dealId), and(isNull(activities.dealId), theirs)) : theirs,
      ),
    )
    .orderBy(asc(activities.occurredAt))
    .limit(limit);
}

/** The soonest of {@link nextMeetings}. */
export async function nextMeeting(db: DbOrTx, of: { contactId: string; dealId?: string }) {
  return (await nextMeetings(db, of, 1))[0] ?? null;
}
