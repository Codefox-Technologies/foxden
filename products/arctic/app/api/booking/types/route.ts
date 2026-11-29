import { NextResponse } from "next/server";
import { getSessionCtx } from "@/lib/auth";
import { createBookingTypeRoute } from "@/lib/booking-handlers";

export const dynamic = "force-dynamic";

/**
 * Create a booking link for the caller. The rules (defaults, the address made
 * from the title, the cap, refused where the server cannot take bookings) are
 * `createBookingTypeRoute` (lib/booking-handlers.ts), shared with the
 * create_booking_link tool.
 */
export async function POST(req: Request) {
  const ctx = await getSessionCtx();
  if (!ctx) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  return createBookingTypeRoute(ctx, req);
}
