import { readJson } from "@codefox/shared/http/body";
import { NextResponse } from "next/server";
import { book, getPublicBookingType, parseBookingRequest } from "@/lib/booking";
import { fennecGuest, fennecRefOf } from "@/lib/booking-fennec";
import { bookingRateLimit } from "@/lib/booking-guard";

export const dynamic = "force-dynamic";

const MAX_BODY_BYTES = 16 * 1024;

const REFUSALS = {
  taken: { status: 409, error: "That time was just taken. Pick another." },
  limit: { status: 429, error: "You already have meetings booked through this link. Cancel one, or ask for another way to find a time." },
  unavailable: { status: 503, error: "This link cannot take bookings right now." },
  calendar: { status: 502, error: "The booking could not be added to the calendar. Try again in a moment." },
} as const;

/**
 * Public. The time is checked again against the host's calendar, so a slot taken since the page loaded answers
 * 409. With neither a name nor an email the guest is the person the link's reference names in Fennec; the
 * answer never names them.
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
  let sent = body.value as Record<string, unknown> | null;
  const ref = fennecRefOf(sent?.ref);
  if (sent && ref && !sent.name && !sent.email) {
    const guest = await fennecGuest(ref);
    if (!guest) return NextResponse.json({ error: "Tell us your name and your email", reason: "who" }, { status: 400 });
    sent = { ...sent, ...guest };
  }
  const request = parseBookingRequest(sent);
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
