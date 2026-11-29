import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { bookingOverviewRoute } from "@/lib/booking-handlers";

export const dynamic = "force-dynamic";

/**
 * The caller's booking links, the meetings booked through them that are still
 * to come, and whether their calendar can take bookings. The rules are
 * `bookingOverviewRoute` (lib/booking-handlers.ts), shared with the
 * list_booking_links tool.
 */
export async function GET() {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return bookingOverviewRoute(ctx);
}
