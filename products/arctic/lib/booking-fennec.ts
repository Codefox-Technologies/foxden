import { askPeer } from "@codefox/shared/suite/call.ts";
import { bookingFile, bookingGuest } from "@codefox/shared/suite/fennec-messages.ts";
import "server-only";
import {
  ARCTIC_BOOKING_LINKS_MAX,
  BOOKING_LINK_REF_PARAM,
  FENNEC_BOOKING_REF_PREFIX,
  FENNEC_RESPONSE_REF_PREFIX,
  type ArcticBookingLinks,
  type FennecBooking,
  type FennecBookingGuest,
} from "@codefox/shared/contracts/arctic-fennec.ts";
import { retryDelayMs, type RetryPolicy } from "@codefox/shared/jobs/retry";
import { decideAutoShare } from "./auto-share";
import { bookingUrl } from "./booking";
import { bookingBlocker, bookingLinksOffered } from "./calendar-booking";
import { getCalendarConnection, getDb } from "./db";
import { fennecPeoplePeer } from "./fennec-people";
import { autoShareLevel, chosenSharing } from "./org-settings";

/**
 * Arctic's half of a meeting offered from a record in Fennec (`@codefox/shared/contracts/arctic-fennec.ts`): the
 * links a member can offer, who a reference was made for, and each booking told to Fennec as it stands. Over the pair
 * the meeting push already uses, and only while that push goes to Fennec (`fennecPeoplePeer`).
 */

const ASK_MS = 3_000;

/** A member's live booking links, oldest first, and whether anybody could book with them now. */
export async function bookingLinksFor(email: string): Promise<ArcticBookingLinks> {
  const db = getDb();
  if (!db || !bookingLinksOffered()) return { state: "server", links: [] };
  const [member] = await db<{ id: string }[]>`
    select id from users where lower(email) = ${email.trim().toLowerCase()} and deactivated_at is null limit 1`;
  if (!member) return { state: "calendar", links: [] };
  const [rows, conn] = await Promise.all([
    db<Array<{ slug: string; title: string; duration_min: number }>>`
      select slug, title, duration_min from booking_types
       where user_id = ${member.id} and active order by created_at, id limit ${ARCTIC_BOOKING_LINKS_MAX}`,
    getCalendarConnection(member.id),
  ]);
  return {
    state: bookingBlocker(conn) ? "calendar" : "ready",
    links: rows.map((r) => ({ url: bookingUrl(r.slug), title: r.title, durationMin: r.duration_min })),
  };
}

/** The reference on a booking page's address when it is one of Fennec's, else null. */
export function fennecRefOf(ref: unknown): string | null {
  return typeof ref === "string" && ref.startsWith(FENNEC_BOOKING_REF_PREFIX) && ref.length <= 200 ? ref : null;
}
/** The reference is for somebody who has just answered a form, and Fennec is there to say who when they book. */
export const answeredAForm = (ref: string): boolean => ref.startsWith(FENNEC_RESPONSE_REF_PREFIX) && fennecPeoplePeer() !== null;
export { BOOKING_LINK_REF_PARAM };

/**
 * Who Fennec made a reference for, or null. For this server alone: a page or an answer to the guest says at most that
 * somebody is known, because a link is forwarded and whoever holds it must not learn who it was for.
 */
export async function fennecGuest(ref: string, fetchImpl?: typeof fetch): Promise<FennecBookingGuest | null> {
  const peer = fennecPeoplePeer();
  if (!peer || !fennecRefOf(ref)) return null;
  const answer = await askPeer(bookingGuest, { ref }, { from: "recall", to: "fennec", peer, timeoutMs: ASK_MS, fetchImpl });
  return answer.ok ? answer.data.guest : null;
}

/** When Fennec is owed a booking's news: now while it is paired, else never. Written with the change itself. */
export function fennecDue(): string | null {
  return fennecPeoplePeer() ? new Date().toISOString() : null;
}

/** About three and a half days of tries, as long as the lead beside it: a Fennec down for a weekend hears it. */
const RETRY: RetryPolicy = { baseMs: 60_000, capMs: 6 * 60 * 60_000, maxAttempts: 21 };
/** How long a drain holds a row it picked up; one that died mid-send frees it by doing nothing. */
const LEASE_MS = 2 * 60_000;

interface DueRow {
  id: string;
  org_id: string;
  user_id: string;
  title: string;
  starts_at: string;
  ends_at: string;
  guest_name: string;
  guest_email: string;
  guest_note: string;
  status: "confirmed" | "cancelled";
  cancelled_by: "guest" | "host" | null;
  ref: string | null;
  crm_state: string;
  crm_lead: boolean | null;
  updated_at: string;
  fennec_attempts: number;
  host_email: string;
  host_name: string | null;
}

/** Whether a meeting this person holds with somebody from outside is shared with the company, by the calendar's own rule. */
async function sharesMeetings(userId: string, orgId: string): Promise<boolean> {
  const conn = await getCalendarConnection(userId);
  const level = decideAutoShare({
    rule: conn?.autoShareRule ?? null,
    sharedLevel: await autoShareLevel(orgId),
    orgDefault: await chosenSharing(orgId),
    orgPeers: 0,
    externals: 1,
    organizerSelf: true,
  });
  return level === "org";
}

/**
 * Tell Fennec each booking it is owed, as the booking stands now. The due time is on the booking's own row and moves a
 * lease ahead in the statement that picks it, so two drains never send one twice; a change made while one is on its
 * way sets the time again, and the finished send leaves that alone.
 *
 * A booking whose link also makes a lead (`crm_state`) is tried again while Fennec does not know the guest: the lead
 * is made from another message, which may still be on its way. One booked with a reference Fennec turns out not to know
 * is owed that lead from then on.
 */
export async function drainFennecBookings(now = new Date(), fetchImpl?: typeof fetch): Promise<{ sent: number; failed: number }> {
  const out = { sent: 0, failed: 0 };
  const db = getDb();
  const peer = fennecPeoplePeer();
  if (!db || !peer) return out;
  const lease = new Date(now.getTime() + LEASE_MS).toISOString();
  const due = await db<DueRow[]>`
    with claimed as (
      update bookings set fennec_due_at = ${lease}
       where id in (
         select id from bookings where fennec_due_at <= ${now.toISOString()} and status <> 'held'
          order by fennec_due_at limit 25 for update skip locked)
      returning *)
    select b.*, u.email as host_email, u.name as host_name, t.crm_lead
      from claimed b join users u on u.id = b.user_id left join booking_types t on t.id = b.type_id`;
  for (const row of due) {
    const booking: FennecBooking = {
      id: row.id,
      status: row.status === "cancelled" ? "cancelled" : "booked",
      title: row.title,
      startsAt: new Date(row.starts_at).toISOString(),
      endsAt: new Date(row.ends_at).toISOString(),
      host: { email: row.host_email, name: row.host_name?.trim() || null },
      guest: { email: row.guest_email, name: row.guest_name },
      note: row.guest_note || null,
      cancelledBy: row.cancelled_by,
      ref: row.ref,
      shared: await sharesMeetings(row.user_id, row.org_id),
      changedAt: new Date(row.updated_at).toISOString(),
    };
    const answer = await askPeer(bookingFile, booking, { from: "recall", to: "fennec", peer, timeoutMs: ASK_MS, fetchImpl });
    // The form makes that lead, and it may still be on its way: told again rather than asked for twice.
    const form = row.ref !== null && answeredAForm(row.ref);
    const lead = answer.ok && !answer.data.filed && row.status === "confirmed" && row.crm_state === "none" && row.crm_lead === true && fennecRefOf(row.ref) !== null && !form;
    if (lead) await db`update bookings set crm_state = 'pending', crm_next_attempt_at = ${now.toISOString()} where id = ${row.id}`;
    const settled = answer.ok && (answer.data.filed || (row.crm_state === "none" && !lead && !form));
    const attempts = row.fennec_attempts + 1;
    const again = settled || attempts >= RETRY.maxAttempts! ? null : new Date(now.getTime() + retryDelayMs(RETRY, attempts)).toISOString();
    await db`
      update bookings set fennec_due_at = ${again}, fennec_attempts = ${settled ? 0 : attempts}
       where id = ${row.id} and fennec_due_at = ${lease}`;
    if (settled) out.sent++;
    else {
      out.failed++;
      if (!again) console.warn(`[booking] gave up telling Fennec about booking ${row.id}: ${answer.ok ? "it knows nobody by that address" : answer.why}`);
    }
  }
  return out;
}

let draining: Promise<unknown> | null = null;

/** Start a drain and do not wait for it; a call while one runs is dropped (the minute's loop comes round again). */
export function kickFennecBookings(): void {
  if (draining || !fennecPeoplePeer()) return;
  draining = drainFennecBookings()
    .catch((err) => console.error(`[booking] telling Fennec failed: ${err instanceof Error ? err.message : "failed"}`))
    .finally(() => {
      draining = null;
    });
}
