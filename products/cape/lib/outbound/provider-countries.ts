/**
 * Whether the phone provider itself lets this install call each country Settings → Calling allows. Before it,
 * an admin could allow a country the provider account blocks, and every call there failed with no useful word: on
 * production, Settings → Calling allowed ZA while the Twilio account's geo permissions had South Africa's ordinary numbers
 * off, and Twilio refused the first +27 dial with 21215.
 *
 *  - **Twilio**: the account's Voice geo permissions, one country at a time (`low_risk_numbers_enabled`). The engine reads
 *    them in the background for every allowed country and answers them over `/outbound-status`
 *    (`./country-permissions.ts`); a country it has not read yet, or could not read, is `unchecked` — said as that, and
 *    never a reason to refuse a dial.
 *  - **Telnyx**: the outbound profile Cape sets up carries the install's profile countries only (`carried`, Settings →
 *    Calling; `lib/outbound/provider-profile.ts`), so any other allowed country is blocked. Settings → Provider's
 *    checklist proves the profile carries those (`lib/provider/telnyx/plan.ts`).
 *
 * Pure and client-safe: `lib/admin/calling.ts` reads it into `outboundStatus`, and the screens draw what it says.
 */
export type CountryPermissionState = "allowed" | "blocked" | "unknown";
/** One country as the engine last read it (`why`: what stopped the read, for `unknown`). */
export interface CountryPermission { state: CountryPermissionState; why: string | null; checkedAt: string }

/** The layer an outbound call passes at the provider: `ok` null when a country could not be checked (and none is blocked). */
export interface ProviderCountries {
  driver: "twilio" | "telnyx";
  ok: boolean | null;
  /** Allowed in Settings → Calling, refused by the provider. */
  blocked: string[];
  /** Allowed in Settings → Calling, not read (yet), or the read failed. */
  unchecked: string[];
  /** Why they could not be read, when Cape knows (the engine not answering, Twilio refusing the key). */
  why: string | null;
  /** Telnyx: the only countries Cape's outbound profile carries. Null on Twilio. */
  carried: string[] | null;
}

/**
 * `read`: the engine's reading (`/outbound-status`'s `countries`), null when the engine is not answering, undefined when
 * it answered without one (an engine from before this reading, or a driver that has none). `carried`: on Telnyx, the
 * countries the install's outbound profile carries.
 */
export function providerCountries(driver: string, allowed: string[], read: Record<string, CountryPermission> | null | undefined,
  carried: string[] | null): ProviderCountries {
  if (driver === "telnyx") {
    const carries = [...(carried ?? [])], blocked = allowed.filter(c => !carries.includes(c));
    return { driver, ok: blocked.length === 0, blocked, unchecked: [], why: null, carried: carries };
  }
  if (!read) return { driver: "twilio", ok: allowed.length ? null : true, blocked: [], unchecked: [...allowed],
    why: read === null ? "the engine isn’t answering" : null, carried: null };
  const blocked = allowed.filter(c => read[c]?.state === "blocked");
  const unchecked = allowed.filter(c => !read[c] || read[c].state === "unknown");
  const why = unchecked.map(c => read[c]?.why).find(w => !!w) ?? null;
  return { driver: "twilio", ok: blocked.length ? false : unchecked.length ? null : true, blocked, unchecked, why, carried: null };
}
