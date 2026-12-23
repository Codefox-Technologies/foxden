import { isSameOrigin as sameOrigin } from "@codefox/shared/auth/same-origin.ts";
import { env } from "@/lib/config/env";

/**
 * The client's address for rate-limit keys: the first hop, which the host's web server sets to its own peer
 * (`$remote_addr`).
 */
export { firstHopClientIp as clientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * The cross-origin guard for the routes that set a cookie or change something: a missing Origin falls back to Fetch
 * Metadata, a foreign one is refused.
 */
export function isSameOrigin(req: Request): boolean {
  return sameOrigin({ origin: req.headers.get("origin"), secFetchSite: req.headers.get("sec-fetch-site") }, env().BASE_URL, "fetch-metadata");
}
