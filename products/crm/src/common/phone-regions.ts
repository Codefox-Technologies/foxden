/**
 * The dialling regions Fennec knows how to read a bare national number in.
 *
 * This lives in `common/` rather than in `config/env.ts` because it is domain
 * data, not configuration: the env var chooses *which* of these applies, and
 * that accessor is the part that belongs beside the schema. Keeping the table
 * there also made `packages/shared`'s env-example parity check read `NONE:`,
 * `AE:`, `ZA:` as environment variables Fennec reads but never documents —
 * which is exactly the kind of thing that check is right to notice, and a fair
 * sign the table was in the wrong file.
 */

/**
 * The dialling region a bare national phone number is read as.
 *
 * `normalized_phone` is the contact dedup key and the inbound-call attribution
 * key, so the country this defaults to is not a display preference — it is
 * part of every contact's stored identity. It was `+971`, compiled in, and on
 * a South African instance that silently turned "082 123 4567" into
 * `+971821234567`: well-formed, unrejected, matching no call that ever comes
 * in, and dialled by click-to-call.
 *
 * `nationalLengths` are the lengths of the national significant number — the
 * digits after the calling code, without the trunk prefix — because that is
 * what both ways of writing a local number share: "082 123 4567" is the trunk
 * "0" and nine of them, "82 123 4567" is the nine alone. Each length is a
 * promise that a number of it written without a "+" is local, which is how a
 * phone reads it too, so a region lists the lengths its plan has and no
 * others. NONE exists precisely so a book that spans countries can decline to
 * guess.
 */
export interface PhoneRegion {
  /** ISO 3166-1 alpha-2, or NONE. */
  code: string;
  /** E.164 country calling code, no "+". Empty for NONE. */
  callingCode: string;
  /** Dialled before a national number inside the country ("0"), or "" where
   *  the plan has none. */
  trunkPrefix: string;
  /** Dialled before an international number, where that is not the "00"
   *  every region reads anyway. */
  intlPrefix?: string;
  /** Lengths of the national significant number, without the trunk prefix. */
  nationalLengths: number[];
  /** The leading "0" of a national number is part of it and stays after the
   *  calling code (Italy: "06 1234 5678" is +39 06 1234 5678), so it is not a
   *  trunk prefix to drop. Such a region lists no `trunkPrefix`, and its
   *  `nationalLengths` count that "0". */
  keepsTrunkZero?: boolean;
}

export const PHONE_REGIONS = {
  /** No expansion: a leading-zero number is left unresolved rather than
   *  guessed at. The right answer for a book that spans countries. */
  NONE: { code: "NONE", callingCode: "", trunkPrefix: "", nationalLengths: [] },
  /** Mobiles are nine digits (50 123 4567), landlines a one-digit area and
   *  seven more. */
  AE: { code: "AE", callingCode: "971", trunkPrefix: "0", nationalLengths: [8, 9] },
  ZA: { code: "ZA", callingCode: "27", trunkPrefix: "0", nationalLengths: [9] },
  /** Ten digits nearly everywhere; nine for 0800 freephone and a few small
   *  exchanges, which the table accepted before it was written this way. */
  GB: { code: "GB", callingCode: "44", trunkPrefix: "0", nationalLengths: [9, 10] },
  FR: { code: "FR", callingCode: "33", trunkPrefix: "0", nationalLengths: [9] },
  IN: { code: "IN", callingCode: "91", trunkPrefix: "0", nationalLengths: [10] },
  KE: { code: "KE", callingCode: "254", trunkPrefix: "0", nationalLengths: [9] },
  NG: { code: "NG", callingCode: "234", trunkPrefix: "0", nationalLengths: [10] },
  /** Landlines nine digits, mobiles ten. */
  EG: { code: "EG", callingCode: "20", trunkPrefix: "0", nationalLengths: [9, 10] },
  /** US/Canada: the whole North American plan shares +1 and ten-digit
   *  numbers. No trunk prefix is listed because the "1" dialled before a
   *  long-distance number is the country code as well, so "1 212 555 0132"
   *  already comes out as +12125550132 as an international number missing
   *  its "+". A call abroad starts "011", which no number here can: an area
   *  code starts 2 to 9. */
  US: { code: "US", callingCode: "1", trunkPrefix: "", intlPrefix: "011", nationalLengths: [10] },
  // Added after the smoke test, which found the list stopped at ten.
  // Each is its plan's calling code, trunk prefix and national lengths.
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
  /** Landlines keep their "0" after +39 and run six to eleven digits with it;
   *  mobiles start with 3 and are nine to ten (a few older ones eleven). */
  IT: { code: "IT", callingCode: "39", trunkPrefix: "", keepsTrunkZero: true, nationalLengths: [6, 7, 8, 9, 10, 11] },
} as const satisfies Record<string, PhoneRegion>;

/** The picker's order: none first, then the countries by name. */
export function pickerRegions(codes: readonly string[]): string[] {
  return [...codes].sort((a, b) => (a === "NONE" ? -1 : b === "NONE" ? 1 : regionName(a).localeCompare(regionName(b))));
}

/** What a person picking a region reads: the country's name and its code ("United Kingdom (GB)"). */
export function regionName(code: string): string {
  if (code === "NONE") return "None: read no number as national";
  if (code === "US") return "United States (US)";
  const name = new Intl.DisplayNames(["en"], { type: "region" }).of(code);
  return name && name !== code ? `${name} (${code})` : code;
}

export type PhoneRegionCode = keyof typeof PHONE_REGIONS;

/**
 * What an instance gets while nobody has said: no country, so a number without
 * "+" is never read as anybody's national number (Anselm: a fresh install
 * must not silently be Dubai). The Overview asks the first admin.
 */
export const FALLBACK_PHONE_REGION: PhoneRegionCode = "NONE";

// ponytail: one value per process, kept like the stored time zone (`time-zone.ts`).
const STORED_REGION = Symbol.for("fennec.storedPhoneRegion");
const stored = globalThis as { [STORED_REGION]?: string };

/** The region stored on the instance (`phone_region`), as the last settings read found it. */
export function rememberStoredPhoneRegion(code: string | undefined): void {
  stored[STORED_REGION] = code?.trim().toUpperCase() || undefined;
}

/** The region somebody chose: `PHONE_REGION` on the box first, else the instance's own; undefined while neither says. */
export function configuredPhoneRegion(): string | undefined {
  return process.env.PHONE_REGION?.trim().toUpperCase() || stored[STORED_REGION];
}
