import { LocalTime } from "@/packages/brand/react/LocalTime";
import type { EnrolmentBooking } from "@/lib/db/schema/outbound";
import { BOOKING_WORDS } from "@/lib/outbound/words";

/**
 * Null for a booking that stands as booked, or for none. An Arctic that never says a move or a cancel
 * leaves the screen silent about both.
 */
export function BookingAfter({ booking }: { booking: EnrolmentBooking | null | undefined }) {
  const W = BOOKING_WORDS;
  if (booking?.state === "moved" && booking.starts_at)
    return (
      <span className="growth-muted">
        {W.movedTo} <LocalTime at={booking.starts_at} />
      </span>
    );
  if (booking?.state === "cancelled" && booking.cancelled_at)
    return (
      <span className="growth-muted">
        {W.cancelledOn} <LocalTime at={booking.cancelled_at} format="date" />
        {booking.cancelled_by ? `, ${W.by[booking.cancelled_by]}` : null}
      </span>
    );
  return null;
}
