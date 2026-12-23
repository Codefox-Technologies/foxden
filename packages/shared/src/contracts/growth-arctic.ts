import { z } from "zod/v4";

/**
 * Growth and Arctic: an outreach email's `{{booking_link}}`. Growth asks Arctic, server to server, for a member's
 * default booking link by their email, and adds a reference of its own to it (`?ref=`, opaque to Arctic, at most
 * `BOOKING_REF_MAX` characters). A booking through that link keeps the reference, and Arctic says so to the suite as
 * `arctic.meeting.booked` (`suite-events.ts`), which Growth reads to stop the person's sequence. The booking's later
 * life rides the feed the same way, with the same `ref`: `arctic.meeting.moved` (its new start) and
 * `arctic.meeting.cancelled` (by the guest or the host). Ids, a time and an enum only: nothing about the guest.
 *
 * Asked through the suite door (`../suite/door.ts`) with the pair secret `GROWTH_ARCTIC_SECRET`. Off until both ends hold it. Arctic
 * answers the oldest of the person's booking links (their default), or null when they have none or are not a member.
 */

/** The query parameter a booking link carries its reference in, and the most characters it may hold. */
export const BOOKING_REF_PARAM = "ref";
export const BOOKING_REF_MAX = 200;
/** A reference's characters: what survives a URL and a calendar description untouched. */
export const BOOKING_REF_SHAPE = /^[A-Za-z0-9._~-]{1,200}$/;

export const arcticBookingLinkRequestSchema = z
  .object({
    v: z.literal(1),
    /** The member whose default link is asked for, as Growth knows them. */
    email: z.string().trim().toLowerCase().email().max(320),
  })
  .strict();
export const arcticBookingLinkAnswerSchema = z
  .object({
    /** The person's default booking link, absolute, or null for none. */
    url: z.string().url().max(2000).nullable(),
    /** Its title as the booking page shows it. */
    title: z.string().max(200).nullable(),
  })
  .strict();
