/**
 * Whether the phone provider itself lets this install call each allowed country. One the engine could not read is
 * `unchecked`: said as that, and never a reason to refuse a dial. Client-safe.
 */
export type CountryPermissionState = "allowed" | "blocked" | "unknown";
export interface CountryPermission { state: CountryPermissionState; why: string | null; checkedAt: string }

/** The layer an outbound call passes at the provider: `ok` null when a country could not be checked (and none is blocked). */
export interface ProviderCountries {
  driver: "twilio" | "telnyx";
  ok: boolean | null;
  blocked: string[];
  unchecked: string[];
  why: string | null;
  /** Telnyx: the only countries Cape's outbound profile carries. Null on Twilio. */
  carried: string[] | null;
}

/**
 * `read` is null when the engine is not answering, undefined when it answered without one. `carried`: on Telnyx, the
 * countries the outbound profile carries.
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
