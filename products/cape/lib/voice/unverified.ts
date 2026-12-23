import { NextResponse } from "next/server";
import { clientIp } from "@/lib/auth/request-guard";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

/**
 * Verified provider traffic arrives in bursts from shared addresses and is never limited, so the limit applies only
 * after the signature check. With no credentials for the route's driver, nothing is kept.
 */
export function refuseBeforePersist(req: Request, v: { credentials: unknown; result: { valid: boolean } }): NextResponse | null {
  if (!v.credentials) return new NextResponse("invalid signature", { status: 403 });
  if (!v.result.valid && !rateLimit("voice-unverified", clientIp(req) ?? "unknown", { max: 30, windowMs: 60_000 })) {
    return new NextResponse("rate limited", { status: 429 });
  }
  return null;
}
