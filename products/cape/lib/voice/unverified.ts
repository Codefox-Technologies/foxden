import { NextResponse } from "next/server";
import { clientIp } from "@/lib/auth/request-guard";
import { rateLimit } from "@codefox/shared/http/rate-limit.ts";

/**
 * Full review (security I2): what a voice route does with a delivery before anything is written. With no credentials for
 * the route's driver there is nothing to verify against and nothing worth keeping (DV C2's rule, now on Twilio's routes
 * too: production has no `TWILIO_*`). An unverified delivery is rate-limited — 30 a minute an address, one budget across
 * every voice route — so a flood is refused unread; the ones under the limit are kept as evidence only
 * (`persistDelivery`). OB-2: verified provider traffic arrives in bursts from shared addresses and is never limited, which
 * is why the limit applies only after the (cheap) signature check has said which kind this is.
 *
 * The response to send, or null to carry on.
 */
export function refuseBeforePersist(req: Request, v: { credentials: unknown; result: { valid: boolean } }): NextResponse | null {
  if (!v.credentials) return new NextResponse("invalid signature", { status: 403 });
  if (!v.result.valid && !rateLimit("voice-unverified", clientIp(req) ?? "unknown", { max: 30, windowMs: 60_000 })) {
    return new NextResponse("rate limited", { status: 429 });
  }
  return null;
}
