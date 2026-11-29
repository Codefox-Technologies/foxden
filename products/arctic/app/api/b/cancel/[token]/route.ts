import { NextResponse } from "next/server";
import { cancelBooking, getBookingByCancelToken } from "@/lib/booking";
import { bookingRateLimit } from "@/lib/booking-guard";

export const dynamic = "force-dynamic";

/**
 * Cancel the booking a cancel link names. Public: the token is the
 * entitlement, and a dead one 404s without saying whether it ever existed.
 * A POST, never a GET, so a mail scanner following the link cancels nothing.
 */
export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const limited = bookingRateLimit(req, "write");
  if (limited) return limited;
  const { token } = await params;
  const booking = await getBookingByCancelToken(token);
  if (!booking) return NextResponse.json({ error: "No such booking" }, { status: 404 });
  if (Date.parse(booking.endsAt) <= Date.now()) {
    return NextResponse.json({ error: "This meeting has already happened." }, { status: 409 });
  }
  const outcome = await cancelBooking(booking, "guest");
  if (outcome === "failed") {
    return NextResponse.json({ error: "The booking could not be cancelled just now. Try again in a moment." }, { status: 502 });
  }
  // `calendarUpdated: false`: recorded, but the host's calendar is no longer connected, so nobody was told.
  return NextResponse.json({ ok: true, cancelled: true, calendarUpdated: outcome !== "cancelled_unsynced" });
}
