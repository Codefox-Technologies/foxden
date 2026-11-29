import { NextResponse } from "next/server";
import { getPublicBookingType, slotsFor } from "@/lib/booking";
import { bookingRateLimit } from "@/lib/booking-guard";

export const dynamic = "force-dynamic";

const MAX_WINDOW_MS = 62 * 86_400_000;

/**
 * The times a booking link offers between `from` and `to` (ISO instants, at
 * most 62 days apart). Public: the visitor has no account. Answers start times
 * only, never what is in the host's calendar. A link that cannot take bookings
 * right now answers an empty list with `unavailable: true`, without saying why.
 */
export async function GET(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const limited = bookingRateLimit(req, "look");
  if (limited) return limited;
  const { slug } = await params;
  const found = await getPublicBookingType(slug);
  if (!found) return NextResponse.json({ error: "No such booking link" }, { status: 404 });

  const query = new URL(req.url).searchParams;
  const from = Date.parse(query.get("from") ?? "");
  const to = Date.parse(query.get("to") ?? "");
  if (Number.isNaN(from) || Number.isNaN(to) || to <= from || to - from > MAX_WINDOW_MS) {
    return NextResponse.json({ error: "Send from and to as ISO instants, at most 62 days apart" }, { status: 400 });
  }
  const answer = await slotsFor(found.type, { from, to });
  if ("unavailable" in answer) return NextResponse.json({ slots: [], unavailable: true });
  return NextResponse.json({ slots: answer.slots.map((s) => new Date(s).toISOString()) });
}
