import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/** The first hop, which the edge proxy sets to its own peer (`$remote_addr`). */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * Against login-CSRF and session fixation on the cookie-setting routes. A missing Origin is allowed, a
 * foreign one refused.
 */
export function isSameOrigin(req: Request): boolean {
  return sameOrigin({ origin: req.headers.get("origin") }, env().BASE_URL, "allow");
}
