import twilio from "twilio";
import type { TwilioAccountRegion } from "@/lib/config/env";

type Options = NonNullable<Parameters<typeof twilio>[2]>;

/**
 * The edge each account region is reached through: `{product}.{edge}.{region}.twilio.com`. A `region` without an
 * `edge` is routed to US1 (Twilio docs). US1 is api.twilio.com, with no edge at all.
 */
const TWILIO_REGION_EDGE: Record<TwilioAccountRegion, string | null> = { us1: null, ie1: "dublin", au1: "sydney" };

export function twilioHost(region: TwilioAccountRegion, product = "api"): string {
  const edge = TWILIO_REGION_EDGE[region];
  return edge ? `${product}.${edge}.${region}.twilio.com` : `${product}.twilio.com`;
}

/**
 * Construct every Twilio REST client here, never with `twilio(...)` directly: with no region or edge in its options,
 * the library takes `TWILIO_EDGE` / `TWILIO_REGION` from the process environment and rewrites every REST host. On US1
 * they are empty strings rather than undefined, because the library's `??` stops only at a value that is not null or
 * undefined.
 */
export function twilioRestClient(username: string, password: string, opts: Omit<Options, "region" | "edge">, region: TwilioAccountRegion = "us1"): ReturnType<typeof twilio> {
  const edge = TWILIO_REGION_EDGE[region];
  return twilio(username, password, { ...opts, region: edge ? region : "", edge: edge ?? "" });
}
