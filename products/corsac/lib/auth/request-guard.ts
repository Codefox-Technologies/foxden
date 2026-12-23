import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * The IP for rate-limit keys and audit evidence. Safe because the edge nginx sets X-Forwarded-For to
 * $remote_addr, not $proxy_add_x_forwarded_for. Any other proxy in front must keep that property, or a signer
 * could forge the IP recorded in the evidence chain.
 * First-hop is not a tunable: the value lands in `audit_events.ip` inside `canonical_bytes` and is hashed into
 * the chain.
 */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * A missing Origin is allowed, because same-origin GET-to-form posts and non-browser callers omit it: only a
 * present, foreign Origin is refused.
 */
export function isSameOrigin(req: Request): boolean {
  return sameOrigin({ origin: req.headers.get("origin") }, env().BASE_URL, "allow");
}
