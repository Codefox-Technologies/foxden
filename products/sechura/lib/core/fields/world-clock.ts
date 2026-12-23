/** An IANA time zone per record. Client-safe. */

/** "europe/london" gives "Europe/London"; null when Intl doesn't know it. */
export function canonicalZone(input: string): string | null {
  const s = input.trim();
  if (!s || s.length > 64 || !/^[A-Za-z0-9_+\-/]+$/.test(s)) return null;
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone: s }).resolvedOptions().timeZone;
  } catch {
    return null;
  }
}

let zones: string[] | null = null;
/** Every zone this runtime knows, UTC first. */
export function zoneList(): string[] {
  if (!zones) {
    const all = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
    zones = ["UTC", ...all.filter((z) => z !== "UTC")];
  }
  return zones;
}
