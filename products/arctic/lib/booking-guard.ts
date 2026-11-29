import "server-only";
import { rateLimit } from "@codefox/shared/http/rate-limit";
import { NextResponse } from "next/server";
import { clientIp } from "./password-lockout";

/**
 * The public booking routes' one guard: a per-address limit, so a script
 * cannot spend a host's calendar quota or fill their week. Looking is cheap
 * and generous; booking and cancelling write to somebody's calendar and are
 * held tighter. Returns the refusal, or null to carry on.
 */
const LIMITS = {
  look: { max: 60, windowMs: 60_000 },
  write: { max: 8, windowMs: 10 * 60_000 },
} as const;

export function bookingRateLimit(req: Request, kind: keyof typeof LIMITS): NextResponse | null {
  if (rateLimit(`booking-${kind}`, clientIp(req.headers), LIMITS[kind])) return null;
  return NextResponse.json({ error: "Too many requests. Try again in a few minutes." }, { status: 429 });
}

/** The same limit for a page a visitor loads, which has headers and no request: false when they are over it. */
export function bookingLookAllowed(headers: { get(name: string): string | null }): boolean {
  return rateLimit("booking-look", clientIp(headers), LIMITS.look);
}
