import type { CountryPermissionRead } from "@/lib/driver/types";
import type { CountryPermission, CountryPermissionState } from "./provider-countries";
import { allowedCountriesEverywhere } from "./rate-warm";

/**
 * The engine's reading of whether the phone provider itself lets this install call each country Settings →
 * Calling allows (Twilio's geo permissions, `lib/driver/twilio/geo.ts`) — read BESIDE the tick, never in a dial or a
 * transfer, and answered over `/outbound-status` to Settings → Calling's "Outbound calling" card and Setup's step
 * (`./provider-countries.ts` words it). Nothing here refuses a call: a blocked country is still dialled, and Twilio's own
 * refusal ends it `provider_country_blocked` with the fix.
 *
 * Kept in memory, per country, and read again once due: an allowed country every 15 minutes (it does not stop being
 * allowed on its own), a blocked one every minute (so an admin who has just ticked it sees it go green), and one Twilio
 * would not answer every 5 minutes. A dial Twilio refused for the country marks it blocked at once (`noteCountryRefused`).
 * An engine restart reads them all again on its first pass.
 */
export const COUNTRY_RECHECK_MS: Record<CountryPermissionState, number> = { allowed: 15 * 60_000, blocked: 60_000, unknown: 5 * 60_000 };

let reader: CountryPermissionRead | null = null;
let clock: () => number = Date.now;
const known = new Map<string, { state: CountryPermissionState; why: string | null; at: number }>();
let running: Promise<number> | null = null;

/** Set by the worker from its driver connection (Twilio); null (Telnyx) reads nothing. `now`: the tests' clock. */
export function configureCountryPermissions(read: CountryPermissionRead | null, opts: { now?: () => number } = {}): void {
  reader = read; clock = opts.now ?? Date.now; known.clear(); running = null;
}

/** One pass (`lib/engine/main.ts`, every minute): each allowed country whose reading is missing or due, read again. */
export function checkCountryPermissions(): Promise<number> {
  if (!reader) return Promise.resolve(0);
  return running ??= (async () => {
    const read = reader!;
    try {
      const due = (await allowedCountriesEverywhere()).filter(c => { const k = known.get(c); return !k || clock() - k.at >= COUNTRY_RECHECK_MS[k.state]; });
      await Promise.all(due.map(async country => {
        const r = await read(country).catch((error: unknown) => ({ state: "unknown" as const, why: error instanceof Error ? error.message : String(error) }));
        known.set(country, { state: r.state, why: r.why, at: clock() });
      }));
      return due.length;
    } finally { running = null; }
  })();
}

/** A dial or an outside transfer the provider refused for its country: blocked now, read again within the minute. */
export function noteCountryRefused(country: string | null): void {
  if (reader && country) known.set(country, { state: "blocked", why: null, at: clock() });
}

/** What the engine knows, for `/outbound-status`; null where nothing is read (no reader). */
export function countryPermissions(): Record<string, CountryPermission> | null {
  if (!reader) return null;
  return Object.fromEntries([...known].map(([country, k]) => [country, { state: k.state, why: k.why, checkedAt: new Date(k.at).toISOString() }]));
}
