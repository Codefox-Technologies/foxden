import { clientIp as readClientIp } from "@codefox/shared/http/client-ip.ts";

/**
 * The rate-limit key. nginx appends the connecting address to `X-Forwarded-For`, so only the
 * **right-most** hop is trustworthy: the left-most is client-controlled and can be rotated to mint
 * unlimited buckets. CF-Connecting-IP is deliberately NOT read: no Cloudflare sits in front, so anybody
 * could forge it. If a CDN is ever put in front, this must change together with `set_real_ip_from` in
 * nginx.
 */
export function clientIp(headers: Pick<Headers, "get">): string {
  return readClientIp(headers, { hop: "last" }) ?? "local";
}
