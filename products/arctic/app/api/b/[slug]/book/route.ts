import { readJson } from "@codefox/shared/http/body";
import { NextResponse } from "next/server";
import { book, getPublicBookingType, parseBookingRequest } from "@/lib/booking";
import { bookingRateLimit } from "@/lib/booking-guard";

export const dynamic = "force-dynamic";

/** A name, an address and a 2,000-character note fit many times over; nothing larger is read. */
const MAX_BODY_BYTES = 16 * 1024;

const REFUSALS = {
  taken: { status: 409, error: "That time was just taken. Pick another." },
  limit: { status: 429, error: "You already have meetings booked through this link. Cancel one, or ask for another way to find a time." },
  unavailable: { status: 503, error: "This link cannot take bookings right now." },
  calendar: { status: 502, error: "The booking could not be added to the calendar. Try again in a moment." },
} as const;

/**
 * Book a time: `{ start, name, email, note?, timeZone? }`. Public. The time is
 * checked again against the host's calendar at this moment, so a slot somebody
 * else took since the page loaded answers 409 rather than a double booking.
 */
export async function POST(req: Request, { params }: { params: Promise<{ slug: string }> }) {
  const limited = bookingRateLimit(req, "write");
  if (limited) return limited;
  const { slug } = await params;
  const found = await getPublicBookingType(slug);
  if (!found) return NextResponse.json({ error: "No such booking link" }, { status: 404 });

  const body = await readJson(req, MAX_BODY_BYTES);
  if (!body.ok) {
    return NextResponse.json(
      { error: body.error === "payload_too_large" ? "That is too much to send with a booking." : "Invalid JSON" },
      { status: body.error === "payload_too_large" ? 413 : 400 },
    );
  }
  const request = parseBookingRequest(body.value);
  if ("error" in request) return NextResponse.json({ error: request.error }, { status: 400 });

  const outcome = await book(found, request);
  if (!outcome.ok) {
    const refusal = REFUSALS[outcome.reason];
    return NextResponse.json({ error: refusal.error, reason: outcome.reason }, { status: refusal.status });
  }
  return NextResponse.json({
    ok: true,
    startsAt: outcome.booking.startsAt,
    endsAt: outcome.booking.endsAt,
    meetingUrl: outcome.booking.meetingUrl,
    cancelUrl: outcome.cancelUrl,
  });
}
