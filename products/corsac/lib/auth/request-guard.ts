import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * The client IP for rate-limit keys and audit evidence: the one entry point in
 * this product, the suite's first-hop wrapper (`firstHopClientIp` in
 * `@codefox/shared/http/client-ip`). Safe because the edge nginx sets XFF to
 * $remote_addr (a single value it controls), not $proxy_add_x_forwarded_for,
 * so the value is not caller-chosen on the production deploy. Any deployment
 * fronting the app with a different proxy MUST preserve that property or a
 * signer could forge the IP recorded in the evidence chain.
 *
 * First-hop is not a tunable. This value lands in `audit_events.ip` inside
 * `canonical_bytes` and is hashed into the chain, so which hop is picked is
 * part of the evidence, not a metric; it was picked once, here, and now lives
 * in the shared wrapper every first-hop product re-exports.
 *
 * Takes a header bag as well as a Request so the server components that read
 * `next/headers` share this definition.
 */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * Cross-origin POST guard for the cookie-setting auth routes. The rule and
 * what it prevents (login-CSRF / session fixation) are
 * `@codefox/shared/auth/same-origin`; what stays here is this product's
 * answer for a missing Origin — allowed, because same-origin GET→form posts
 * and non-browser callers omit it, so the check only fires on a present,
 * foreign Origin.
 */
export function isSameOrigin(req: Request): boolean {
  return sameOrigin({ origin: req.headers.get("origin") }, env().BASE_URL, "allow");
}
