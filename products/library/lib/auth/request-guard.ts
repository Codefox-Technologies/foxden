import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * The client's address for rate-limit keys: the first hop, which the edge proxy sets to its own peer
 * (`$remote_addr`). The wrapper and its nginx coupling are `@codefox/shared/http/client-ip`.
 */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * Cross-origin POST guard for the cookie-setting auth routes (login-CSRF, session fixation): the rule
 * is `@codefox/shared/auth/same-origin`; a missing Origin is allowed, a foreign one refused.
 */
export function isSameOrigin(req: Request): boolean {
  return sameOrigin({ origin: req.headers.get("origin") }, env().BASE_URL, "allow");
}
