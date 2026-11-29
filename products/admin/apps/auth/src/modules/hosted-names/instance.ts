import { hostedNamesConfig } from "@/config/env";
import { godaddyDns } from "./dns";
import type { HostedNamesPorts } from "./service";

/**
 * The live ports, or `null` when hosted names are not configured — every
 * route then answers `503 not_configured` before reading a body. Built per
 * request: it is a handful of closures, and reading the config each time is
 * what makes "all four or none" hold for every request rather than at boot.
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
