import { CALLBACK_MAX_DAYS, CALLBACK_MIN_LEAD_SECONDS, zonedToUtc, type CallbackBookingRefusal } from "@/lib/outbound/callbacks";

/** Kept in the draft so it survives a reload. Date and time are the callee's wall clock in `zone`. */
export type Booking = {
  on: boolean;
  date: string; time: string;
  owner: "me" | "team";
  /** `requested-time` evidence. Never ticked for the agent. */
  requested: boolean;
  zone: string | null; zoneSource: "number" | "line" | null;
  refused: CallbackBookingRefusal | null;
};
export const NEW_BOOKING: Booking = { on: false, date: "", time: "", owner: "me", requested: false, zone: null, zoneSource: null, refused: null };

export type BookingProblem = "incomplete" | "no_zone" | "past" | "too_far";
export function bookingDue(booking: Booking | undefined, now = Date.now()): { dueAt: string } | { problem: BookingProblem } {
  if (!booking?.date || !booking.time) return { problem: "incomplete" };
  if (!booking.zone) return { problem: "no_zone" };
  const at = zonedToUtc(booking.date, booking.time, booking.zone);
  if (!at) return { problem: "incomplete" };
  if (at.getTime() < now + CALLBACK_MIN_LEAD_SECONDS * 1000) return { problem: "past" };
  if (at.getTime() > now + CALLBACK_MAX_DAYS * 86_400_000) return { problem: "too_far" };
  return { dueAt: at.toISOString() };
}

/** The line's hours and the sales hours are the engine's to check on Save. */
export const CALLBACK_SLOTS = Array.from({ length: 12 }, (_, i) => `${String(8 + i).padStart(2, "0")}:00`);

export function openSlots(booking: Booking, date: string, now = Date.now()): string[] {
  return CALLBACK_SLOTS.filter(time => "dueAt" in bookingDue({ ...booking, date, time }, now));
}
