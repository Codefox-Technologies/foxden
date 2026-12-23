/**
 * The ONE reader of `X-Forwarded-For`; a product never reads the header itself. The product's nginx config decides
 * which hop is trustworthy:
 * - `"first"`: nginx sets `X-Forwarded-For $remote_addr`, so the header holds only the peer.
 * - `"last"`: nginx sets `$proxy_add_x_forwarded_for`, which APPENDS the peer, so every earlier entry is
 * caller-chosen.
 * With the wrong hop a caller picks a fresh rate-limit bucket and audit address per request. Change it only
 * together with that product's nginx config, never to match another product. Corsac's is also hashed into its
 * evidence chain (`audit_events.ip`).
 * `realIp` reads `X-Real-IP`: `"prefer"` before the forwarded header, `"fallback"` when that is empty. `undefined`
 * when there is nothing: keep each product's own constant for that, since it is a live rate-limit bucket name.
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
 * For every product whose nginx sets `X-Forwarded-For $remote_addr`. One whose proxy appends the peer pins `{ hop:
 * "last" }` itself.
 */
export function firstHopClientIp(source: Request | HeaderBag): string | undefined {
  return clientIp(source, { hop: "first" });
}
