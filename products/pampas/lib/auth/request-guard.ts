import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * The client IP for rate-limit keys, from the first hop. Safe because the edge nginx sets X-Forwarded-For to
 * $remote_addr, not $proxy_add_x_forwarded_for. A deployment behind a different proxy must preserve that, or a caller
 * could forge the login and setup rate-limit key per request.
 */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/** Require a matching Origin or trusted Fetch Metadata fallback. The rule and
 *  what it prevents are `@codefox/shared/auth/same-origin`; this product is
 *  the stricter of the two about a missing Origin. */
export function isSameOrigin(req: Request): boolean {
  return sameOrigin(
    {
      origin: req.headers.get("origin"),
      secFetchSite: req.headers.get("sec-fetch-site"),
    },
    env().BASE_URL,
    "fetch-metadata",
  );
}
