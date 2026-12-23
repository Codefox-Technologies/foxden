import { phoneRegion, type PhoneRegion } from "@/config/env";

/**
 * Emails lowercased and trimmed, phones to E.164. `normalized_phone` is not a display string but the dedup
 * and call attribution key, so a wrong region writes a wrong identity nothing downstream can tell. The
 * region is configuration (`PHONE_REGION`).
 */

export function normalizeEmail(email: string | null | undefined): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) return null;
  return trimmed;
}

/**
 * Null when the input cannot be a plausible phone number. Reads:
 * - "+971 50 123 4567", and the "00" prefix or the region's own ("011 44 20 7946 0958" on a US instance)
 * - the region's national format, "050 123 4567" is +971501234567 on an AE instance
 * - the same without its trunk prefix, "50 123 4567"
 * - an international number missing only its "+", when its length is not one the region's own numbers have
 * `region` defaults to the instance's. With `PHONE_REGIONS.NONE` a leading-zero number gives null rather
 * than a guess.
 */
export function normalizePhone(
  phone: string | null | undefined,
  region: PhoneRegion = phoneRegion(),
): string | null {
  if (!phone) return null;
  let digits = phone.replace(/[^\d+]/g, "");
  if (!digits) return null;

  // Only a region that says so reads "011": in South Africa "011 123 4567" is Johannesburg with its trunk
  // "0".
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
      // National format: the trunk prefix is dropped and the country calling code takes its place.
      digits = `+${callingCode}${digits.slice(trunkPrefix.length)}`;
    } else if (digits.startsWith("0") && !region.keepsTrunkZero) {
      // A trunk prefix is not a country code: "082..." must not become "+082...". Where the "0" is part of the
      // number (Italy), the next branch keeps it.
      return null;
    } else if (nationalLengths.includes(digits.length)) {
      // The national number without its trunk prefix. Asked before the international reading below, which
      // accepts it too, wrongly: "50 123 4567" would become +501, Belize, and "(212) 555-0132" +212, Morocco.
      digits = `+${callingCode}${digits}`;
    } else if (digits.length >= 9 && digits.length <= 15) {
      // International, just missing its "+". Never a length this region's own numbers have: those were read as
      // local above.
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
 * Stripped from the END of a company name and nowhere else. Lower-case, dots removed, one token each:
 * "(Pty) Ltd" is stripped in two passes. Not configurable: a wrong setting would silently merge two
 * customers, and a curated company alias covers what matching gets wrong.
 */
const LEGAL_SUFFIXES = new Set([
  // Anglosphere
  "inc", "incorporated", "llc", "lc", "ltd", "limited", "plc", "llp", "lp",
  // "company", "corporation" and "trust" are deliberately absent: they carry identity inside real names
  // ("Wellcome Trust"), and the acronym layer counts on them.
  "co", "corp", "cc",
  // Southern Africa: every registered company is "(Pty) Ltd".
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
 * The key all four duplicate-detection layers compare on, and a stored column
 * (`companies.normalized_name`), so changing this function means running
 * `scripts/renormalize-company-names.ts`. Suffixes come off the END only: anywhere else "SA Metals" and
 * "Metals" become the same company. The last significant word is never stripped.
 */
export function normalizeCompanyName(name: string | null | undefined): string | null {
  if (!name) return null;
  // Dots go before word-splitting, so "S.A." and "B.V." arrive as one token each.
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
 * Dedup layer 2: the initials of the *normalized* name's significant words ("first national bank" is
 * "fnb"). Null for a single word: an acronym of one letter is noise.
 */
export function companyAcronym(name: string | null | undefined): string | null {
  const normalized = normalizeCompanyName(name);
  if (!normalized) return null;
  const words = normalized.split(" ").filter((w) => w && !ACRONYM_STOPWORDS.has(w));
  if (words.length < 2) return null;
  return words.map((w) => w[0]).join("");
}
