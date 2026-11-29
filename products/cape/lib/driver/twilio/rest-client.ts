import twilio from "twilio";
import type { TwilioAccountRegion } from "@/lib/config/env";

type Options = NonNullable<Parameters<typeof twilio>[2]>;

/**
 * The edge each account region is reached through. Twilio's REST host is `{product}.{edge}.{region}.twilio.com`, and
 * "specifying a `region` without specifying an `edge` will result in requests being routed to US1"; the edge label
 * "does not control how your traffic enters Twilio's network", it only names the region (Twilio docs, Global
 * Infrastructure → Using the REST API in a non-US Region, and Legacy regions: au1 is sydney, ie1 is dublin; read).
 * US1 is the global host, api.twilio.com, with no edge at all.
 */
export const TWILIO_REGION_EDGE: Record<TwilioAccountRegion, string | null> = { us1: null, ie1: "dublin", au1: "sydney" };

/** A Twilio product's host for the account's region: `api.twilio.com` on US1, `api.dublin.ie1.twilio.com` on IE1. */
export function twilioHost(region: TwilioAccountRegion, product = "api"): string {
  const edge = TWILIO_REGION_EDGE[region];
  return edge ? `${product}.${edge}.${region}.twilio.com` : `${product}.twilio.com`;
}

/**
 * Every Twilio REST client Cape builds. Construct one here, never with `twilio(...)` directly:
 * `regions.test.ts` fails a source file that does.
 *
 * The twilio library rewrites each REST host to `api.<edge>.<region>.twilio.com` from its options or, when those are
 * null or undefined, from `TWILIO_EDGE` / `TWILIO_REGION` in the process environment (`BaseTwilio.setOpts`). Production
 * set those two names for the conference region and the softphone edge, and every engine call went to the IE1 API
 * with a US1 key. So every client says it outright. On US1: empty strings rather than undefined, because `??` stops
 * only at a value that is not null or undefined, and `getHostname` leaves the host alone when the region is empty.
 * On IE1 or AU1 (`CAPE_TWILIO_REGION`): that region and its edge, so every host the library builds
 * (api, voice, pricing) carries both. The test pins all three against the installed library.
 */
export function twilioRestClient(username: string, password: string, opts: Omit<Options, "region" | "edge">, region: TwilioAccountRegion = "us1"): ReturnType<typeof twilio> {
  const edge = TWILIO_REGION_EDGE[region];
  return twilio(username, password, { ...opts, region: edge ? region : "", edge: edge ?? "" });
}
