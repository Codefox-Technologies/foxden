import { hostedNamesConfig } from "@/config/env";
import { godaddyDns } from "./dns";
import type { HostedNamesPorts } from "./service";

/**
 * `null` when not configured: every route then answers `503 not_configured` before reading a body. The config
 * is read per request, so "all four or none" holds for every request.
 */
export function hostedNamesPorts(): HostedNamesPorts | null {
  const config = hostedNamesConfig();
  if (!config) return null;
  return {
    dns: godaddyDns({
      zone: config.zone,
      sub: config.sub,
      credential: config.credential,
      fetch: (input, init) => fetch(input, init),
    }),
    fetch: (input, init) => fetch(input, init),
    domain: config.domain,
    weeklyCap: config.weeklyCap,
    liveCap: config.liveCap,
  };
}
