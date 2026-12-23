import type { FennecBooking } from "@codefox/shared/contracts/arctic-fennec.ts";
import { meetingBookedSchema, meetingDeletedSchema, meetingEnhancedSchema } from "@codefox/shared/contracts/events.ts";
import { recallMeetingSchema, websiteLeadSchema, type RecallMeeting, type WebsiteLead } from "./validation";

/**
 * `/api/webhooks/arctic` and `/api/webhooks/recall` share these keys, so a delivery to one is a replay at
 * the other: keep the stored prefix. The id may be `id` or, in an older payload, `meetingId`; both must
 * give the same key.
 */
export function arcticMeetingIdempotencyKey(payload: Record<string, unknown>): string | null {
  // A booking is not a meeting yet: its own prefix, so the meeting that comes of it is never mistaken for
  // its replay.
  if (isArcticBooking(payload)) {
    return typeof payload.id === "string" && payload.id ? `recall-booking:${payload.id}` : null;
  }
  // Its own key (the id and the moment Arctic withdrew it), so a retried withdrawal de-duplicates and a
  // meeting shared again later is not blocked by it.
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

/** `meeting.deleted`: the meeting was deleted or made Private in Arctic, and Fennec must let go of it. */
export function isArcticWithdrawal(payload: unknown): boolean {
  return !!payload && typeof payload === "object" && (payload as { type?: unknown }).type === "meeting.deleted";
}

export function arcticWithdrawnMeetingId(payload: unknown): string {
  return meetingDeletedSchema.parse(payload).id;
}

/**
 * Accepts the shared contract's shape first, then the older one: stored deliveries and an Arctic that has
 * not updated still carry it.
 */
export function normalizeArcticMeeting(payload: unknown): RecallMeeting {
  const contract = meetingEnhancedSchema.safeParse(payload);
  if (contract.success) {
    const event = contract.data;
    // Fennec does not enforce per-person access, so a scoped meeting is refused whatever the sender was set up
    // to export.
    if (event.visibility !== undefined && event.visibility !== "org") {
      throw new Error("meeting_not_exportable: Fennec accepts org meetings only");
    }
    return recallMeetingSchema.parse({
      meetingId: event.id,
      title: event.title,
      platform: event.platform,
      meetingUrl: event.meetingUrl,
      recallUrl: event.sourceUrl,
      startedAt: event.startedAt,
      durationSec: event.durationSec,
      organizerEmail: event.organizerEmail,
      attendees: event.attendees,
      summary: event.summary,
      transcript: event.transcript ?? null,
      bookingId: event.bookingId ?? null,
    });
  }
  // A payload from an older Arctic build, or a delivery stored before the event contract.
  return recallMeetingSchema.parse(payload);
}

/** `meeting.booked`: somebody booked through a person's Arctic link, and its owner chose to tell the CRM. */
export function isArcticBooking(payload: unknown): boolean {
  return !!payload && typeof payload === "object" && (payload as { type?: unknown }).type === "meeting.booked";
}

/**
 * Through the same intake as a website enquiry, so a guest Fennec already knows is folded onto their
 * record. `booking` is what the booking door takes, for the meeting itself; the note is already in the
 * enquiry's message.
 */
export function arcticBookingLead(payload: unknown): { lead: WebsiteLead; sourceDetail: string; booking: FennecBooking } {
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
    booking: {
      id: event.id,
      status: "booked",
      title: event.title,
      startsAt: event.startsAt,
      endsAt: new Date(Date.parse(event.startsAt) + event.durationMin * 60_000).toISOString(),
      host: { email: event.hostEmail, name: event.hostName },
      guest: { email: event.guestEmail, name: event.guestName },
      note: null,
      cancelledBy: null,
      ref: null,
      shared: true,
      changedAt: event.emittedAt,
    },
  };
}
