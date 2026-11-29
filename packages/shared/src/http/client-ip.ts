/**
 * The caller's address, read from the headers the box's own reverse proxy
 * wrote: the ONE reader of `X-Forwarded-For` in the suite
 * (a product never reads the header itself).
 *
 * **Which hop is trustworthy is decided by nginx, not by this file**, and the
 * two rules in the suite are both right for the proxy in front of them:
 *
 * - `hop: "first"`: the vhost sets `proxy_set_header X-Forwarded-For
 *   $remote_addr`, so the header holds exactly one value, the peer nginx saw,
 *   and anything the client sent is overwritten. Cape, Corsac, Pampas (its
 *   staff routes), Library, Culpeo, and Admin's sign-in callbacks.
 * - `hop: "last"`: the vhost sets `$proxy_add_x_forwarded_for`, which APPENDS
 *   the peer to whatever the client sent, so only the right-most entry is
 *   nginx's and every earlier one is caller-chosen. Fennec, Arctic, Pampas'
 *   public routes (`lib/http.ts`) and Admin's device flow.
 *
 * Read the wrong hop for your proxy and a caller picks a fresh rate-limit
 * bucket (and a fresh audit address) per request by sending the header
 * itself. So a product's hop is part of its deploy: change it only together
 * with that product's nginx config, and never "fix" one product to match
 * another. Corsac's first hop is also hashed into its evidence chain
 * (`audit_events.ip` inside `canonical_bytes`), so for Corsac it is not a
 * tunable at all.
 *
 * `realIp` reads `X-Real-IP` (which nginx sets to the peer outright):
 * `"prefer"` before the forwarded header (Admin's device flow), `"fallback"`
 * only when the forwarded header is empty (Arctic). Absent, it is never read.
 *
 * Returns `undefined` when there is nothing to read; each product keeps its
 * own constant for that case (`"local"`, `"unknown"`), because the constant is
 * a rate-limit bucket name and changing it moves live counts.
 */

export interface ClientIpOptions {
  hop: "first" | "last";
  realIp?: "prefer" | "fallback";
}

export type HeaderBag = { get(name: string): string | null };

export function clientIp(source: Request | HeaderBag, options: ClientIpOptions): string | undefined {
  const headers: HeaderBag = source instanceof Request ? source.headers : source;
  const real = () => headers.get("x-real-ip")?.trim() || undefined;
  if (options.realIp === "prefer") {
    const r = real();
    if (r) return r;
  }
  const hops = (headers.get("x-forwarded-for") ?? "").split(",").map((h) => h.trim());
  const picked = options.hop === "first" ? hops[0] : hops.filter(Boolean).at(-1);
  if (picked) return picked;
  return options.realIp === "fallback" ? real() : undefined;
}

/**
 * The first-hop reading, as one wrapper: every product whose nginx sets
 * `X-Forwarded-For $remote_addr` reads the same thing, and each of them
 * carried the same three-line `clientIp` in its `lib/auth/request-guard`
 * earlier. A product re-exporting this (`export { firstHopClientIp
 * as clientIp }`) keeps its callers and its comment; one whose proxy
 * appends the peer keeps a local pin of `{ hop: "last" }` instead, because
 * its hop is its own deploy fact and so is its no-header bucket constant.
 */
export function firstHopClientIp(source: Request | HeaderBag): string | undefined {
  return clientIp(source, { hop: "first" });
}
