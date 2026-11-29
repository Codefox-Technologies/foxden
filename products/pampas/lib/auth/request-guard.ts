import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * The client IP for rate-limit keys: the suite's first-hop wrapper
 * (`firstHopClientIp` in `@codefox/shared/http/client-ip`). Safe because the
 * edge nginx sets XFF to $remote_addr (a single value it controls), not
 * $proxy_add_x_forwarded_for, so the value is not caller-chosen on the
 * production deploy. Any deployment fronting the app with a different proxy
 * MUST preserve that property or a caller could forge the login/setup
 * rate-limit key per request. (The public routes' last-hop reading is
 * `lib/http.ts`'s own, for the same reason: the hop is the vhost's.)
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
