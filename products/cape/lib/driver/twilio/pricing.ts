import type twilio from "twilio";
import type { PriceListEntry } from "@/lib/outbound/billing";

type Client = ReturnType<typeof twilio>;
const notFound = (error: unknown) => typeof error === "object" && error !== null && (error as { status?: number }).status === 404;

export function twilioCallPrice(client: Client) {
  return async (callSid: string) => {
    try {
      const c = await client.calls(callSid).fetch();
      return { status: String(c.status), price: c.price ?? null, priceUnit: c.priceUnit ?? null, duration: c.duration ?? null };
    } catch (error) { if (notFound(error)) return null; throw error; }
  };
}

/**
 * Entry by entry: each entry's destination prefixes, the origination prefixes it applies to (`ALL`: any origin), and
 * its price per minute. A dial is priced at the entry its own number matches, not at the country's dearest. Null when
 * Twilio lists no USD price.
 */
export function twilioTerminationPrices(client: Client) {
  return async (country: string) => {
    const c = await client.pricing.v2.voice.countries(country).fetch();
    if (c.priceUnit && c.priceUnit.toUpperCase() !== "USD") return null;
    return { sourceUrl: `https://pricing.twilio.com/v2/Voice/Countries/${country}`, entries: priceListEntries(c.outboundPrefixPrices ?? []) };
  };
}

export function priceListEntries(list: unknown[]): PriceListEntry[] {
  const digits = (v: unknown) => (Array.isArray(v) ? v : []).map(String).filter(p => /^[0-9]{1,15}$/.test(p));
  return list.map(p => {
    const raw = p as Record<string, unknown>;
    const origination = raw.originationPrefixes ?? raw.origination_prefixes;
    return { destinationPrefixes: digits(raw.destinationPrefixes ?? raw.destination_prefixes),
      originationPrefixes: Array.isArray(origination) && origination.map(String).includes("ALL") ? [] : digits(origination),
      usdPerMin: Number(raw.currentPrice ?? raw.current_price ?? raw.basePrice ?? raw.base_price),
      friendlyName: typeof (raw.friendlyName ?? raw.friendly_name) === "string" ? String(raw.friendlyName ?? raw.friendly_name) : null };
  }).filter(e => e.destinationPrefixes.length && Number.isFinite(e.usdPerMin) && e.usdPerMin > 0);
}
