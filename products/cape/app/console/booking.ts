import { CALLBACK_MAX_DAYS, CALLBACK_MIN_LEAD_SECONDS, zonedToUtc, type CallbackBookingRefusal } from "@/lib/outbound/callbacks";

/**
 * Plan 03 P5: a callback being booked on the wrap-up, as the draft keeps it (so it survives a reload with the rest of
 * the draft). The date and time are the callee's wall clock in `zone` (`GET /api/agent/callback-zone`); nothing is
 * booked until the wrap-up is saved, when `bookingDue` turns them into the instant the engine stores.
 */
export type Booking = {
  /** "Schedule a call back" on an inbound Follow up; a Call back later always books. */
  on: boolean;
  date: string; time: string;
  owner: "me" | "team";
  /** They asked for this time — `requested-time` evidence. Never ticked for her. */
  requested: boolean;
  zone: string | null; zoneSource: "number" | "line" | null;
  /** The engine refused the last save's booking (`callback_refused`), until she changes it. */
  refused: CallbackBookingRefusal | null;
};
export const NEW_BOOKING: Booking = { on: false, date: "", time: "", owner: "me", requested: false, zone: null, zoneSource: null, refused: null };

export type BookingProblem = "incomplete" | "no_zone" | "past" | "too_far";
/** The instant a booking names, or what stops it — checked here so Save waits for a time the engine would take. */
export function bookingDue(booking: Booking | undefined, now = Date.now()): { dueAt: string } | { problem: BookingProblem } {
  if (!booking?.date || !booking.time) return { problem: "incomplete" };
  if (!booking.zone) return { problem: "no_zone" };
  const at = zonedToUtc(booking.date, booking.time, booking.zone);
  if (!at) return { problem: "incomplete" };
  if (at.getTime() < now + CALLBACK_MIN_LEAD_SECONDS * 1000) return { problem: "past" };
  if (at.getTime() > now + CALLBACK_MAX_DAYS * 86_400_000) return { problem: "too_far" };
  return { dueAt: at.toISOString() };
}

/** The picker's quick times, on the hour through a working day; any other time is typed. The line's hours and the
 * sales hours stay the engine's to check on Save (`checkBooking`), as they always were. */
export const CALLBACK_SLOTS = Array.from({ length: 12 }, (_, i) => `${String(8 + i).padStart(2, "0")}:00`);

/** The quick times that can be booked on `date`: the same check Save makes (`bookingDue`), so today's gone hours and
 * the hours past the 28-day edge on the last day are off. None until the callee's zone is read. */
export function openSlots(booking: Booking, date: string, now = Date.now()): string[] {
  return CALLBACK_SLOTS.filter(time => "dueAt" in bookingDue({ ...booking, date, time }, now));
}
