import { meetingBookedSchema, meetingDeletedSchema, meetingEnhancedSchema } from "@codefox/shared/contracts/events.ts";
import { recallMeetingSchema, websiteLeadSchema, type RecallMeeting, type WebsiteLead } from "./validation";

/**
 * Both `/api/webhooks/arctic` and the legacy `/api/webhooks/recall` endpoint
 * feed this same key namespace. Keeping the stored prefix stable is what makes
 * a delivery to one endpoint a replay when it later arrives at the other —
 * **and what makes the contract migration safe**: Arctic now posts a
 * `meeting.enhanced` whose id field is `id`, not `meetingId`, and a key derived
 * from the new field alone would let every already-imported meeting arrive
 * again as new.
 */
export function arcticMeetingIdempotencyKey(payload: Record<string, unknown>): string | null {
  // A booking is not a meeting yet and has an id of its own kind: a prefix apart, so the meeting that
  // later comes of it can never be mistaken for its replay.
  if (isArcticBooking(payload)) {
    return typeof payload.id === "string" && payload.id ? `recall-booking:${payload.id}` : null;
  }
  // A withdrawal is not a replay of the meeting it withdraws: its own key (the id and the moment Arctic
  // withdrew it), so a retried delivery of the same withdrawal still de-duplicates, and a meeting shared
  // again later is not blocked by it.
  if (isArcticWithdrawal(payload)) {
    return typeof payload.id === "string" && payload.id && typeof payload.emittedAt === "string" && payload.emittedAt
      ? `recall:${payload.id}:withdrawn:${payload.emittedAt}`
      : null;
  }
  const id =
    typeof payload.id === "string" && payload.id
      ? payload.id
      : typeof payload.meetingId === "string" && payload.meetingId
        ? payload.meetingId
        : null;
  return id ? `recall:${id}` : null;
}

/** `meeting.deleted`: Arctic's meeting was deleted, or made Private, and Fennec must let go of it. */
export function isArcticWithdrawal(payload: unknown): boolean {
  return !!payload && typeof payload === "object" && (payload as { type?: unknown }).type === "meeting.deleted";
}

/** The Arctic meeting id a withdrawal names. */
export function arcticWithdrawnMeetingId(payload: unknown): string {
  return meetingDeletedSchema.parse(payload).id;
}

/**
 * Accept either shape and return Fennec's internal one.
 *
 * Arctic's bridge moved onto `@codefox/shared/contracts` — one schema, both
 * ends, `orgId` finally present. But senders and receivers are separate
 * deployments, so for the length of a rollout both shapes are in flight, and
 * deliveries already sitting in `webhook_deliveries` carry the old one. The
 * documented order is receivers first (accept both), then senders (emit the
 * new one), then drop the fallback a release later.
 *
 * The contract shape is tried first: it is the one that will be true from now
 * on, and it is the stricter of the two.
 */
export function normalizeArcticMeeting(payload: unknown): RecallMeeting {
  const contract = meetingEnhancedSchema.safeParse(payload);
  if (contract.success) {
    const event = contract.data;
    // Fennec is an org-wide CRM and does not enforce per-person access, so a
    // scoped meeting is refused whatever the sender was set up to export.
    if (event.visibility !== undefined && event.visibility !== "org") {
      throw new Error("meeting_not_exportable: Fennec accepts org meetings only");
    }
    return recallMeetingSchema.parse({
      meetingId: event.id,
      title: event.title,
      platform: event.platform,
      meetingUrl: event.meetingUrl,
      // The contract calls it `sourceUrl` — a deep link back into whichever
      // product emitted the event, rather than a field named after one of them.
      recallUrl: event.sourceUrl,
      startedAt: event.startedAt,
      durationSec: event.durationSec,
      organizerEmail: event.organizerEmail,
      attendees: event.attendees,
      summary: event.summary,
      transcript: event.transcript ?? null,
    });
  }
  // Pre-contract payload from an Arctic build that has not rolled yet, or a
  // delivery persisted before this release.
  return recallMeetingSchema.parse(payload);
}

/** `meeting.booked`: somebody booked a time through a person's Arctic booking link, and its owner chose to tell the CRM. */
export function isArcticBooking(payload: unknown): boolean {
  return !!payload && typeof payload === "object" && (payload as { type?: unknown }).type === "meeting.booked";
}

/**
 * A booking as the inbound lead it is: the guest, with what they booked and
 * what they wrote as the enquiry's message. It goes through the same intake as
 * a website enquiry, so a guest Fennec already knows is folded onto their
 * record instead of being filed twice.
 */
export function arcticBookingLead(payload: unknown): { lead: WebsiteLead; sourceDetail: string } {
  const event = meetingBookedSchema.parse(payload);
  const when = new Date(event.startsAt).toISOString().replace("T", " ").slice(0, 16);
  const message = [
    `Booked "${event.title}" (${event.durationMin} minutes) with ${event.hostName ?? event.hostEmail} for ${when} UTC.`,
    event.meetingUrl ? `Meeting link: ${event.meetingUrl}` : null,
    event.note,
  ]
    .filter(Boolean)
    .join("\n\n");
  return {
    lead: websiteLeadSchema.parse({ name: event.guestName, email: event.guestEmail, message, submittedAt: event.emittedAt }),
    sourceDetail: `Arctic booking: ${event.title}`.slice(0, 200),
  };
}
