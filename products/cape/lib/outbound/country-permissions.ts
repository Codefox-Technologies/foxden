import type { CountryPermissionRead } from "@/lib/driver/types";
import type { CountryPermission, CountryPermissionState } from "./provider-countries";
import { allowedCountriesEverywhere } from "./rate-warm";

/**
 * Read BESIDE the tick, never in a dial or a transfer. Nothing here refuses a call: a blocked country is still
 * dialled, and Twilio's own refusal ends it. A blocked country is read again every minute, so an admin who has just
 * allowed it sees it change.
 */
const COUNTRY_RECHECK_MS: Record<CountryPermissionState, number> = { allowed: 15 * 60_000, blocked: 60_000, unknown: 5 * 60_000 };

let reader: CountryPermissionRead | null = null;
let clock: () => number = Date.now;
const known = new Map<string, { state: CountryPermissionState; why: string | null; at: number }>();
let running: Promise<number> | null = null;

export function configureCountryPermissions(read: CountryPermissionRead | null, opts: { now?: () => number } = {}): void {
  reader = read; clock = opts.now ?? Date.now; known.clear(); running = null;
}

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

export function countryPermissions(): Record<string, CountryPermission> | null {
  if (!reader) return null;
  return Object.fromEntries([...known].map(([country, k]) => [country, { state: k.state, why: k.why, checkedAt: new Date(k.at).toISOString() }]));
}
