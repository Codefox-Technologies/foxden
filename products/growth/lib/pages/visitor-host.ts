import { createHmac, timingSafeEqual } from "node:crypto";
import { currentSecret } from "@/lib/links/secrets";

/**
 * The gate (`./host.ts`) rewrites a request to Growth's own routes, and Next hands it on with the server's own Host;
 * so the gate names the address in a header sealed with the app's secret for that one host, and a route believes it
 * only when the seal holds. A header anyone else sets (or X-Forwarded-Host, which is never read) says nothing.
 */
export const VISITOR_HOST_HEADER = "x-growth-page-domain";

const seal = (host: string): string => createHmac("sha256", currentSecret()).update(`growth.page-domain:${host}`).digest("base64url");

export const visitorHostValue = (host: string): string => `${host} ${seal(host)}`;

export function visitorHost(req: Request): string | null {
  const [host, given] = (req.headers.get(VISITOR_HOST_HEADER) ?? "").split(" ");
  if (host && given) {
    const want = Buffer.from(seal(host));
    const got = Buffer.from(given);
    if (want.length === got.length && timingSafeEqual(want, got)) return host;
  }
  return req.headers.get("host");
}
