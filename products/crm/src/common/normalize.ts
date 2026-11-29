import { phoneRegion, type PhoneRegion } from "@/config/env";

/**
 * Contact dedup normalization: emails lowercased/trimmed, phones to E.164.
 *
 * The phone half used to end "with UAE (+971) defaulting since Codefox is
 * based in Dubai", and that sentence was the whole bug. `normalized_phone` is
 * not a display string — it is the dedup key and the inbound-call attribution
 * key — so on any instance outside the UAE the default did not merely look
 * wrong, it wrote a wrong identity to the database and nothing downstream
 * could tell. "082 123 4567" became `+971821234567`, which is a perfectly
 * well-formed E.164 number that passes every check below, matches no incoming
 * call, and gets dialled by click-to-call.
 *
 * So the region is configuration now (`PHONE_REGION`), defaulting to AE so
 * nothing about the Codefox instance changes, and every caller keeps working
 * untouched because it is a defaulted parameter rather than nine edited call
 * sites.
 */

export function normalizeEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Normalize a phone number to E.164. Handles:
 *  - already-international "+971 50 123 4567" / "+27 82 123 4567"
 *  - "00" international prefix, and the region's own where it differs,
 *    "011 44 20 7946 0958" → +442079460958 on a US instance
 *  - the configured region's national format, "050 123 4567" → +971501234567
 *    on an AE instance, "082 123 4567" → +27821234567 on a ZA one
 *  - the same number without its trunk prefix, "50 123 4567" → +971501234567,
 *    and "(212) 555-0132" → +12125550132 on a US one
 *  - an international number missing only its "+", "27821234567", when its
 *    length is not one the region's own numbers have
 *
 * Returns null when the input cannot be a plausible phone number.
 *
 * `region` is a parameter so the pure function stays pure and testable; it
 * defaults to the instance's configured region so that no call site has to
 * know. Pass `PHONE_REGIONS.NONE` (or set `PHONE_REGION=NONE`) for a book that
 * spans countries: a leading-zero number is then left alone rather than
 * guessed at, which yields a null instead of a confident wrong answer.
 */
export function normalizePhone(
  phone: string | null | undefined,
  region: PhoneRegion = phoneRegion(),
): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[^\d+]/g, "");
  if (!digits) return null;

  // North America dials abroad with "011", and only a region that says so
  // reads it: in South Africa "011 123 4567" is Johannesburg with its trunk "0".
  const { intlPrefix } = region;
  if (intlPrefix && digits.startsWith(intlPrefix)) digits = `+${digits.slice(intlPrefix.length)}`;
  if (digits.startsWith("00")) digits = `+${digits.slice(2)}`;

  if (!digits.startsWith("+")) {
    const { callingCode, trunkPrefix, nationalLengths } = region;
    if (
      trunkPrefix &&
      digits.startsWith(trunkPrefix) &&
      nationalLengths.includes(digits.length - trunkPrefix.length)
    ) {
      // National format for this region: the trunk prefix is dropped and the
      // country calling code takes its place.
      digits = `+${callingCode}${digits.slice(trunkPrefix.length)}`;
    } else if (digits.startsWith("0") && !region.keepsTrunkZero) {
      // A trunk prefix is not a country code, and reading "082…" as "+082…"
      // is how a national number becomes a plausible-looking foreign one.
      // Where the "0" is part of the number (Italy), the next branch keeps it.
      return null;
    } else if (nationalLengths.includes(digits.length)) {
      // The same national number without its trunk prefix — how people write
      // their own mobile, and how every US or Canadian number is written. It
      // is asked before the international reading below because that reading
      // accepts it too, wrongly: "50 123 4567" becomes +501, Belize, and
      // "(212) 555-0132" becomes +212, Morocco. Both are well-formed, both
      // were stored as the contact's identity, and click-to-call dialled them.
      digits = `+${callingCode}${digits}`;
    } else if (digits.length >= 9 && digits.length <= 15) {
      // Already international, just missing its "+" — "27821234567" on a UAE
      // instance. Never a length this region's own numbers have: those were
      // read as local above.
      digits = `+${digits}`;
    } else {
      return null;
    }
  }

  const e164 = digits;
  if (!/^\+[1-9]\d{7,14}$/.test(e164)) return null;
  return e164;
}

/**
 * Legal-entity suffixes, stripped from the END of a company name and nowhere
 * else. Lower-case, dots already removed, one token each — "(Pty) Ltd" is two
 * of them and gets stripped in two passes.
 *
 * The list is deliberately global rather than configurable. A knob here would
 * be a knob whose wrong setting silently merges two customers, and there is
 * already a precise escape hatch for the cases matching gets wrong: a curated
 * company alias (`add_company_alias`). One list that covers everyone is the
 * cheaper half of that trade.
 */
const LEGAL_SUFFIXES = new Set([
  // Anglosphere
  "inc", "incorporated", "llc", "lc", "ltd", "limited", "plc", "llp", "lp",
  // "company", "corporation" and "trust" are deliberately absent: unlike the
  // abbreviations they are ordinary nouns that carry identity inside real
  // names ("Wellcome Trust"), and the acronym layer already counts on them.
  "co", "corp", "cc",
  // Southern Africa — every registered company here is "(Pty) Ltd", and its
  // absence is why "Acme (Pty) Ltd" and "Acme Ltd" were two companies.
  "pty", "npc", "soc",
  // Gulf
  "fzco", "fze", "fzc", "fzllc", "dmcc", "wll", "sae", "psc", "pjsc", "jsc",
  // Western Europe
  "gmbh", "mbh", "ag", "kg", "kgaa", "ohg", "ug", "se", "eg",
  "bv", "nv", "cv", "vof",
  "sarl", "eurl", "sas", "sasu", "sa", "sci", "snc",
  "spa", "srl", "sapa", "scarl",
  "sl", "slu", "sau", "sc",
  "lda", "unipessoal",
  // Nordics / Baltics
  "ab", "hb", "kb", "as", "asa", "ans", "oy", "oyj", "aps", "ivs", "ehf",
  // Central / Eastern Europe
  "kft", "zrt", "nyrt", "bt", "sro", "doo", "dd", "ad", "ood", "eood",
  "ooo", "oao", "zao", "pao",
  // Asia-Pacific
  "sdn", "bhd", "pte", "kk", "gk", "yk", "kabushiki", "kaisha", "tbk", "pt",
]);

/**
 * A company name reduced to the part that identifies it — the key all four
 * duplicate-detection layers compare on, and a stored column
 * (`companies.normalized_name`), so changing this function means re-running
 * `scripts/renormalize-company-names.ts`.
 *
 * Suffixes come off the END only. Stripping them anywhere in the string is
 * what made "SA Metals" and "Metals" the same company, dissolved "Spa
 * Retreats" into "retreats", and left "Sas Institute" as "institute" — the
 * two- and three-letter suffixes are also ordinary words and the first word
 * of a name is the one carrying its identity. Trailing is where a legal form
 * actually appears.
 *
 * The last significant word is never stripped: a company registered as "Trust"
 * keeps its name rather than normalizing to nothing.
 */
export function normalizeCompanyName(name: string | null | undefined): string | null {
  if (!name) return null;
  // Dots go before word-splitting, so "S.A." and "B.V." arrive as one token
  // each rather than as pairs of single letters no suffix rule can match.
  const words = name
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
  while (words.length > 1 && LEGAL_SUFFIXES.has(words[words.length - 1]!)) words.pop();
  return words.join(" ") || null;
}

// Words that carry no identity, dropped before taking initials.
const ACRONYM_STOPWORDS = new Set(["and", "of", "the", "for", "a", "an"]);

/**
 * Company-name acronym (dedup layer 2): the initials of the significant words of
 * the *normalized* name, dropping stopwords. "first national bank" → "fnb";
 * "international business machines" → "ibm". Returns null for a single
 * significant word (an acronym of one letter is noise, not identity), so the
 * caller matches "either side's acronym equals the other's normalized form".
 */
export function companyAcronym(name: string | null | undefined): string | null {
  const normalized = normalizeCompanyName(name);
  if (!normalized) return null;
  const words = normalized.split(" ").filter((w) => w && !ACRONYM_STOPWORDS.has(w));
  if (words.length < 2) return null;
  return words.map((w) => w[0]).join("");
}
