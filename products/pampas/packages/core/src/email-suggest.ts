// Local, zero-dependency "did you mean" for the commonest email-domain typos.
// No network, no AI — a respondent who types "gmial.com" gets a one-tap fix. It
// only ever suggests a domain from the known list, and only when the typed
// domain is a near-miss (one edit away), so it never "corrects" a legitimate
// company address it simply doesn't recognise.

const COMMON_DOMAINS = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.uk", "hotmail.com",
  "hotmail.co.uk", "outlook.com", "live.com", "msn.com", "icloud.com",
  "me.com", "aol.com", "proton.me", "protonmail.com", "zoho.com",
];

// ".com" slips that are not real TLDs (always safe to fix), and the real TLDs that are one
// slip from ".com" (fixed only when the result is a known domain).
const FAKE_COM = new Set(["con", "cmo", "cpm", "vom", "xom", "ocm", "comm", "coom", "cim"]);
const REAL_NEAR_COM = new Set(["co", "om", "cm"]);

// Damerau-Levenshtein (optimal string alignment), bailing out once the distance
// is provably over `max`. Transpositions count as ONE edit, not two — the single
// commonest email-domain typo is a swap ("gmial" for "gmail"), which plain
// Levenshtein scores as distance 2 and would miss.
function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  const la = a.length, lb = b.length;
  const d: number[][] = Array.from({ length: la + 1 }, () => new Array<number>(lb + 1).fill(0));
  for (let i = 0; i <= la; i++) d[i][0] = i;
  for (let j = 0; j <= lb; j++) d[0][j] = j;
  for (let i = 1; i <= la; i++) {
    let rowMin = d[i][0];
    for (let j = 1; j <= lb; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, d[i - 2][j - 2] + 1);
      d[i][j] = v;
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
  }
  return d[la][lb];
}

/**
 * Returns a corrected email address when the domain looks like a typo of a
 * common one, or null when there's nothing to suggest (empty, malformed, an
 * exact known domain, or an unrecognised domain that's not a near-miss).
 */
export function suggestEmail(raw: string): string | null {
  const value = raw.trim();
  const at = value.lastIndexOf("@");
  if (at <= 0 || at === value.length - 1) return null;
  const local = value.slice(0, at);
  const domain = value.slice(at + 1).toLowerCase();
  if (!domain.includes(".") || COMMON_DOMAINS.includes(domain)) return null;
  // A mistyped ".com" is fixed first, so a domain with BOTH typos ("gmial.con") is still one
  // edit from the list. Fake TLDs are always fixed; real ones (.co, .om) only when that lands
  // on a known domain, so a genuine Colombian or Omani address is left alone.
  const dot = domain.lastIndexOf(".");
  const tld = domain.slice(dot + 1);
  const fixedTld = FAKE_COM.has(tld) || REAL_NEAR_COM.has(tld) ? `${domain.slice(0, dot)}.com` : domain;
  const candidates = fixedTld === domain ? [domain] : [fixedTld, domain];
  let best: { domain: string; distance: number } | null = null;
  for (const typed of candidates) {
    for (const candidate of COMMON_DOMAINS) {
      const distance = editDistance(typed, candidate, 1);
      if (distance <= 1 && (!best || distance < best.distance)) best = { domain: candidate, distance };
    }
  }
  if (best) return `${local}@${best.domain}`;
  return FAKE_COM.has(tld) ? `${local}@${fixedTld}` : null;
}
