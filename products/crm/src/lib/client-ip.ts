import { clientIp as readClientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * Real client IP, used as the rate-limit key.
 *
 * The topology is client → nginx → app, with nothing in front. nginx sets
 * `X-Forwarded-For $proxy_add_x_forwarded_for`, which appends the connecting
 * address to whatever the client sent. So the **right-most** hop is the one
 * our own proxy wrote and is the only trustworthy entry. The left-most is
 * fully client-controlled and can be rotated to mint an unlimited number of
 * rate-limit buckets — never read it.
 *
 * CF-Connecting-IP is deliberately NOT consulted. It was, on the assumption
 * that Cloudflare sat in front; it does not (the certificate is issued
 * directly against this host, and responses carry no cf-ray). With no
 * Cloudflare to set that header, nginx forwards whatever the client sends,
 * making it forgeable — trusting it would reintroduce exactly the bypass this
 * function exists to prevent.
 *
 * ponytail: if a CDN is ever put in front, this must change together with a
 * trusted-proxy config in nginx (`set_real_ip_from`) — the right-most hop
 * would then be the CDN's address, not the visitor's.
 */
export function clientIp(headers: Pick<Headers, "get">): string {
  // The reader is the suite's (`@codefox/shared/http/client-ip`); `"local"` is Fennec's bucket for no header.
  return readClientIp(headers, { hop: "last" }) ?? "local";
}
