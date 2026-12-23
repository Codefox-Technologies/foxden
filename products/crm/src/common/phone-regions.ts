/**
 * In `common/` rather than `config/env.ts`: domain data, and packages/shared's env-example parity check
 * would read `NONE:`, `AE:` as undocumented environment variables.
 */

/**
 * `normalized_phone` is the dedup and call attribution key, so the region is part of every contact's
 * stored identity. `nationalLengths` are the digits after the calling code, without the trunk prefix. Each
 * length is a promise that a number of it written without a "+" is local, so a region lists only the
 * lengths its plan has. NONE is for a book that spans countries.
 */
export interface PhoneRegion {
  /** ISO 3166-1 alpha-2, or NONE. */
  code: string;
  /** E.164 country calling code, no "+". Empty for NONE. */
  callingCode: string;
  /** Dialled before a national number inside the country ("0"), or "" where the plan has none. */
  trunkPrefix: string;
  /** Dialled before an international number, where that is not the "00" every region reads anyway. */
  intlPrefix?: string;
  /** Without the trunk prefix. */
  nationalLengths: number[];
  /**
   * The leading "0" is part of the number and stays after the calling code (Italy: "06 1234 5678" is +39 06
   * 1234 5678). Such a region lists no `trunkPrefix`, and its `nationalLengths` count that "0".
   */
  keepsTrunkZero?: boolean;
}

export const PHONE_REGIONS = {
  /** A leading-zero number is left unresolved rather than guessed at. */
  NONE: { code: "NONE", callingCode: "", trunkPrefix: "", nationalLengths: [] },
  /** Mobiles nine digits (50 123 4567), landlines a one-digit area and seven more. */
  AE: { code: "AE", callingCode: "971", trunkPrefix: "0", nationalLengths: [8, 9] },
  ZA: { code: "ZA", callingCode: "27", trunkPrefix: "0", nationalLengths: [9] },
  /** Ten digits nearly everywhere; nine for 0800 freephone and a few small exchanges. */
  GB: { code: "GB", callingCode: "44", trunkPrefix: "0", nationalLengths: [9, 10] },
  FR: { code: "FR", callingCode: "33", trunkPrefix: "0", nationalLengths: [9] },
  IN: { code: "IN", callingCode: "91", trunkPrefix: "0", nationalLengths: [10] },
  KE: { code: "KE", callingCode: "254", trunkPrefix: "0", nationalLengths: [9] },
  NG: { code: "NG", callingCode: "234", trunkPrefix: "0", nationalLengths: [10] },
  /** Landlines nine digits, mobiles ten. */
  EG: { code: "EG", callingCode: "20", trunkPrefix: "0", nationalLengths: [9, 10] },
  /**
   * The whole North American plan. No trunk prefix is listed because the "1" dialled first is the country
   * code as well, so "1 212 555 0132" already comes out right. A call abroad starts "011", which no number
   * here can: an area code starts 2 to 9.
   */
  US: { code: "US", callingCode: "1", trunkPrefix: "", intlPrefix: "011", nationalLengths: [10] },
  /** Canada shares the North American plan with the US. */
  CA: { code: "CA", callingCode: "1", trunkPrefix: "", intlPrefix: "011", nationalLengths: [10] },
  /** Mobiles nine digits (83 123 4567), landlines seven to nine with the area code. */
  IE: { code: "IE", callingCode: "353", trunkPrefix: "0", nationalLengths: [7, 8, 9] },
  /** An open plan: area code and subscriber number together run seven to eleven digits. */
  DE: { code: "DE", callingCode: "49", trunkPrefix: "0", nationalLengths: [7, 8, 9, 10, 11] },
  AU: { code: "AU", callingCode: "61", trunkPrefix: "0", nationalLengths: [9] },
  NL: { code: "NL", callingCode: "31", trunkPrefix: "0", nationalLengths: [9] },
  /** Landlines eight digits, mobiles nine. */
  BE: { code: "BE", callingCode: "32", trunkPrefix: "0", nationalLengths: [8, 9] },
  /** No trunk prefix: every number is dialled as written, nine digits. */
  ES: { code: "ES", callingCode: "34", trunkPrefix: "", nationalLengths: [9] },
  PT: { code: "PT", callingCode: "351", trunkPrefix: "", nationalLengths: [9] },
  /** Landlines eight digits, mobiles nine. */
  SA: { code: "SA", callingCode: "966", trunkPrefix: "0", nationalLengths: [8, 9] },
  QA: { code: "QA", callingCode: "974", trunkPrefix: "", nationalLengths: [8] },
  MA: { code: "MA", callingCode: "212", trunkPrefix: "0", nationalLengths: [9] },
  /** Landlines eight digits, mobiles nine. */
  DZ: { code: "DZ", callingCode: "213", trunkPrefix: "0", nationalLengths: [8, 9] },
  TN: { code: "TN", callingCode: "216", trunkPrefix: "", nationalLengths: [8] },
  /**
   * Landlines keep their "0" after +39 and run six to eleven digits with it; mobiles start with 3 and are
   * nine to ten (a few older ones eleven).
   */
  IT: { code: "IT", callingCode: "39", trunkPrefix: "", keepsTrunkZero: true, nationalLengths: [6, 7, 8, 9, 10, 11] },
} as const satisfies Record<string, PhoneRegion>;

export function pickerRegions(codes: readonly string[]): string[] {
  return [...codes].sort((a, b) => (a === "NONE" ? -1 : b === "NONE" ? 1 : regionName(a).localeCompare(regionName(b))));
}

/** "United Kingdom (GB)". */
export function regionName(code: string): string {
  if (code === "NONE") return "None: read no number as national";
  if (code === "US") return "United States (US)";
  const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code);
  return name && name !== code ? `${name} (${code})` : code;
}

export type PhoneRegionCode = keyof typeof PHONE_REGIONS;

/**
 * No country, so a number without "+" is never read as anybody's national number. The Overview asks the
 * first admin.
 */
export const FALLBACK_PHONE_REGION: PhoneRegionCode = "NONE";

// One value per process, kept like the stored time zone (`time-zone.ts`).
const STORED_REGION = Symbol.for("fennec.storedPhoneRegion");
const stored = globalThis as { [STORED_REGION]?: string };

export function rememberStoredPhoneRegion(code: string | undefined): void {
  stored[STORED_REGION] = code?.trim().toUpperCase() || undefined;
}

/** `PHONE_REGION` on the box first, else the instance's own; undefined while neither says. */
export function configuredPhoneRegion(): string | undefined {
  return process.env.PHONE_REGION?.trim().toUpperCase() || stored[STORED_REGION];
}
