import { sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { DEFAULT_CALLING } from "@/lib/admin/calling";
import { LOOKED_UP_REFRESH_DAYS, priceListAge, testOnlyAssumeUnbounded, unratedIsBounded, type TerminationLookup } from "./billing";


/** A failed look-up is not tried again for this long (REVIEW-2 IA): no Pricing API call per press of Call. */
export const FAILED_LOOKUP_RETRY_MS = 10 * 60_000;

let terminationLookup: TerminationLookup | null = null;
let lookupNow: () => number = Date.now;
const failedUntil = new Map<string, number>();
const inFlight = new Map<string, Promise<void>>();
/**
 * Set by the worker from its driver connection (Twilio); null leaves an unrated destination refused. `now` (tests) is
 * the clock of the failed-look-up memory; `assumeUnbounded` (a test seam, refused in production) treats every driver as
 * Twilio is treated, so the dials on a Telnyx test world can show the rate check.
 */
export function configureTerminationLookup(lookup: TerminationLookup | null, opts: { now?: () => number; assumeUnbounded?: boolean } = {}): void {
  testOnlyAssumeUnbounded(!!opts.assumeUnbounded);
  terminationLookup = lookup; lookupNow = opts.now ?? Date.now;
  failedUntil.clear(); inFlight.clear();
}

/**
 * REVIEW-2 IA, 0081: a destination country's price list read in the BACKGROUND — never inside a dial or a transfer, whose
 * request is refused `rate_unavailable` at once while the country has no price — and kept prefix by prefix in
 * `call_rate_prefixes`, so the next press is priced at its own number's entry (`prefixRate`). One look-up per country at a
 * time; a failed one (an error, nothing listed, no price in range) is not tried again for `FAILED_LOOKUP_RETRY_MS`. A list
 * already kept is read again only on `refresh`, and then replaces the old one whole. A rate a person declared or a bill
 * taught (`call_rates`) is never touched.
 */
export function warmTerminationRate(driver: string, country: string | null | undefined, refresh = false): Promise<void> {
  if (unratedIsBounded(driver) || !terminationLookup || !country || !/^[A-Z]{2}$/.test(country)) return Promise.resolve();
  const key = `${driver}:${country}`;
  if ((failedUntil.get(key) ?? 0) > lookupNow()) return Promise.resolve();
  const running = inFlight.get(key);
  if (running) return running;
  const lookup = terminationLookup;
  const work = (async () => {
    try {
      if (!refresh && (await priceListAge(db, driver, country)).listed) return;
      const found = await lookup(country);
      const entries = (found?.entries ?? []).filter(e => e.usdPerMin > 0 && e.usdPerMin < 10 && e.destinationPrefixes.length);
      if (!found || !entries.length) { failedUntil.set(key, lookupNow() + FAILED_LOOKUP_RETRY_MS); return; }
      await db.transaction(async tx => {
        await tx.execute(sql`DELETE FROM call_rate_prefixes WHERE driver = ${driver} AND country = ${country} AND source = 'looked-up'`);
        // One row per destination prefix and origination set; a prefix listed twice for the same origins keeps its dearer price.
        const rows = new Map<string, { prefix: string; origination: string[]; usd: number; name: string | null }>();
        for (const e of entries) {
          const origination = [...new Set(e.originationPrefixes)].sort();
          for (const prefix of new Set(e.destinationPrefixes)) {
            const k = `${prefix}|${origination.join(",")}`, had = rows.get(k);
            if (!had || had.usd < e.usdPerMin) rows.set(k, { prefix, origination, usd: e.usdPerMin, name: e.friendlyName?.slice(0, 200) ?? null });
          }
        }
        for (const r of rows.values()) await tx.execute(sql`INSERT INTO call_rate_prefixes (driver, country, destination_prefix, origination, usd_per_min,
            friendly_name, source, source_url, observed_at)
          VALUES (${driver}, ${country}, ${r.prefix}, ARRAY[${sql.join(r.origination.map(o => sql`${o}`), sql`, `)}]::text[], ${r.usd}, ${r.name}, 'looked-up',
            ${found.sourceUrl}, clock_timestamp())
          ON CONFLICT (driver, country, destination_prefix, origination) DO UPDATE SET usd_per_min = EXCLUDED.usd_per_min,
            friendly_name = EXCLUDED.friendly_name, source = EXCLUDED.source, source_url = EXCLUDED.source_url, observed_at = EXCLUDED.observed_at`);
      });
      failedUntil.delete(key);
    } catch (error) {
      failedUntil.set(key, lookupNow() + FAILED_LOOKUP_RETRY_MS);
      console.error(`Cape termination rate look-up for ${country} failed: ${error instanceof Error ? error.message : String(error)}`);
    } finally { inFlight.delete(key); }
  })();
  inFlight.set(key, work);
  return work;
}
/**
 * Every country any tenant's Settings → Calling allows (a tenant with no settings row allows `DEFAULT_CALLING`'s), sorted —
 * what the engine prices (`warmAllowedRates`) and asks the provider's geo permissions of (`./country-permissions.ts`).
 */
export async function allowedCountriesEverywhere(): Promise<string[]> {
  const rows = await db.execute<{ country: string }>(sql`SELECT DISTINCT jsonb_array_elements_text(countries) AS country FROM outbound_settings`);
  const [bare] = await db.execute<{ yes: boolean }>(sql`SELECT EXISTS (SELECT 1 FROM tenants t WHERE NOT EXISTS
    (SELECT 1 FROM outbound_settings s WHERE s.tenant_id = t.id)) AS yes`);
  return [...new Set([...rows.map(r => r.country), ...(bare.yes ? DEFAULT_CALLING.countries : [])])].sort();
}

/** Every background look-up still running (tests wait for them). */
export async function settleRateWarmups(): Promise<void> { await Promise.all([...inFlight.values()]); }

/**
 * REVIEW-2 IA and m4 (tw-parity), 0081: the engine's pass (every minute, beside the tick) that keeps the
 * price list of every country Settings → Calling allows — so a country an admin has just allowed is priced before anyone
 * presses Call — and reads a list again once it is `LOOKED_UP_REFRESH_DAYS` old. Only where the unrated bound is no
 * ceiling (Twilio). A country with a declared rate is read too: its own list prices each number more exactly than one
 * rate for a kind. Each look-up is `warmTerminationRate`'s (one per country at a time, a failure remembered for 10 minutes).
 */
export async function warmAllowedRates(driver: string): Promise<number> {
  if (unratedIsBounded(driver)) return 0;
  const allowed = await allowedCountriesEverywhere();
  const stale = await db.execute<{ country: string }>(sql`SELECT DISTINCT country FROM call_rate_prefixes WHERE driver = ${driver} AND source = 'looked-up'
    AND observed_at < clock_timestamp() - ${LOOKED_UP_REFRESH_DAYS} * interval '1 day'`);
  const work: Promise<void>[] = [];
  for (const country of allowed) if (!(await priceListAge(db, driver, country)).listed) work.push(warmTerminationRate(driver, country));
  for (const { country } of stale) work.push(warmTerminationRate(driver, country, true));
  await Promise.all(work);
  return work.length;
}
