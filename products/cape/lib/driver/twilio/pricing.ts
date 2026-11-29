import type twilio from "twilio";
import type { PriceListEntry } from "@/lib/outbound/billing";

/**
 * Twilio's prices, read (tw-parity review I1 and I2). Nothing here decides anything: the ledger
 * (`lib/executor/reservations.ts`) settles a call from `callPrice`, and a destination's price list is kept, prefix by
 * prefix, from `terminationPrices` (`lib/outbound/rate-warm.ts`).
 */
type Client = ReturnType<typeof twilio>;
const notFound = (error: unknown) => typeof error === "object" && error !== null && (error as { status?: number }).status === 404;

/** One Call resource's price as the bill reads it (`twilioLegBill`); null is its 404. */
export function twilioCallPrice(client: Client) {
  return async (callSid: string) => {
    try {
      const c = await client.calls(callSid).fetch();
      return { status: String(c.status), price: c.price ?? null, priceUnit: c.priceUnit ?? null, duration: c.duration ?? null };
    } catch (error) { if (notFound(error)) return null; throw error; }
  };
}

/**
 * 0081: a country's outbound price list from Twilio's Pricing API (`GET /v2/Voice/Countries/{ISO}`), entry by entry — each
 * entry's destination prefixes, the origination prefixes it applies to (`ALL`: any origin), its price per minute and its
 * name ("Programmable Outbound Minute - United Kingdom - Mobile"). A dial is priced at the entry its own number matches
 * (`lib/outbound/billing.ts` `prefixRate`), not at the dearest prefix of the country. Null when Twilio lists no USD price.
 */
export function twilioTerminationPrices(client: Client) {
  return async (country: string) => {
    const c = await client.pricing.v2.voice.countries(country).fetch();
    if (c.priceUnit && c.priceUnit.toUpperCase() !== "USD") return null;
    return { sourceUrl: `https://pricing.twilio.com/v2/Voice/Countries/${country}`, entries: priceListEntries(c.outboundPrefixPrices ?? []) };
  };
}

/** The entries of a Twilio price list (camelCase from the library, snake_case as the API sends it), ALL as no origination. */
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
