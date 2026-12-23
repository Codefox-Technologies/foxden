import "server-only";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { NextResponse } from "next/server";
import { clientIp } from "./password-lockout";

/**
 * Per address, so a script cannot spend a host's calendar quota or fill their week. Booking and cancelling
 * write to a calendar, so they are held tighter than looking. Null to carry on.
 */
const LIMITS = {
  look: { max: 60, windowMs: 60_000 },
  write: { max: 8, windowMs: 10 * 60_000 },
} as const;

export function bookingRateLimit(req: Request, kind: keyof typeof LIMITS): NextResponse | null {
  if (rateLimit(`booking-${kind}`, clientIp(req.headers), LIMITS[kind])) return null;
  return NextResponse.json({ error: "Too many requests. Try again in a few minutes." }, { status: 429 });
}

/** For a page, which has headers and no request: false when over the limit. */
export function bookingLookAllowed(headers: { get(name: string): string | null }): boolean {
  return rateLimit("booking-look", clientIp(headers), LIMITS.look);
}
