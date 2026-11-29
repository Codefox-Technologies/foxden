import { getCountryCallingCode } from "libphonenumber-js/max";
import { db } from "@/lib/db/client";
import { users } from "@/lib/db/schema/auth";
import { consentRecords } from "@/lib/db/schema/outbound";

/**
 * Stage 3c review I1: a "Service" call needs the number to be a known customer of the client (or to have called in
 * within 90 days). The outbound tests that dial a number for its own sake — not to test that rule — record it as a
 * customer first, the way an admin would (Settings → Calling), so their calls stay about what they test.
 */
/**
 * 0081: a provider price list with one entry — the whole country (its calling code) at one price, from any origin — as a
 * test's termination look-up returns it (`configureTerminationLookup`).
 */
export function onePrice(country: string, usdPerMin: number) {
  return { sourceUrl: `https://pricing.twilio.com/v2/Voice/Countries/${country}`,
    entries: [{ destinationPrefixes: [getCountryCallingCode(country as never)], originationPrefixes: [], usdPerMin, friendlyName: `Programmable Outbound Minute - ${country}` }] };
}

export async function knownCustomers(tenantId: string, clientId: string, e164s: string[]): Promise<void> {
  await db.insert(users).values({ id: "usr_customerrecorder", email: "customers@cape.test", name: "Customer records" }).onConflictDoNothing();
  await db.insert(consentRecords).values(e164s.map((e164, i) => ({ id: `cns_knowncustomer${String(i).padStart(3, "0")}`, tenantId, clientId, e164,
    kind: "existing-customer", outcome: "given", source: "admin", reference: "test customer", recordedBy: "usr_customerrecorder" })));
}
