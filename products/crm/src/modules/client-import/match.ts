import { isFreeMailDomain } from "@codefox/shared/tenancy";
import { companyAcronym, normalizeCompanyName } from "@/common/normalize";

/**
 * Names are compared as everywhere (`normalizeCompanyName`), and then with the spaces taken out too,
 * because a folder is named `fairview-promotions` and the company "Fairview Promotions (Pty) Ltd". The
 * instance's own brands are never a client.
 */

export interface CompanyRecord {
  id: string;
  name: string;
  website?: string | null;
  aliases?: readonly string[];
}

export interface Candidate {
  id: string;
  name: string;
  /** 0 to 1: 1 is the company's own name, alias or domain. */
  score: number;
  how: string;
}

interface NameMatch {
  company: Candidate | null;
  candidates: Candidate[];
  /** Set when the name is the instance's own brand rather than a client. */
  house: string | null;
  /** The instance's own brand the name holds, client candidates or not: what its files say never files it. */
  brand: string | null;
}

const MATCH_AT = 0.75;
/** Without this lead over the next company, a match is ambiguous. */
const CLEAR_LEAD = 0.1;
/** Below this a company is not worth listing as a candidate. */
const CANDIDATE_AT = 0.5;

const compact = (words: readonly string[]) => words.join("");
/** Leading words that say nothing on their own: "The Foschini Group" is never matched on "the". */
const LEAD_STOPWORDS = new Set(["the", "a", "an", "and", "of", "for", "my", "our", "your", "new", "group"]);
const wordsOf = (s: string | null | undefined) => (normalizeCompanyName(s) ?? "").split(" ").filter(Boolean);

/** Labels a registrable name sits under (`acme.co.za`). */
const SECOND_LEVEL = new Set(["co", "com", "org", "net", "ac", "edu", "gov", "ltd", "plc", "nom", "or", "ne", "gob", "mil", "info", "biz"]);

/** Without its scheme, port, path or `www.`. */
function hostOf(website: string | null | undefined): string | null {
  const raw = (website ?? "").trim().toLowerCase();
  if (!raw) return null;
  const host = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#:]/)[0]!.replace(/^www\./, "");
  return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host : null;
}

/**
 * Hosts many companies share (a site builder, a code host, a social page, free mail): a company whose
 * website is on one has no domain to match on. A subdomain counts: `acme.wixsite.com` is Wix's.
 */
const SHARED_HOSTS = [
  "google.com", "wixsite.com", "wix.com", "github.io", "github.com", "facebook.com", "instagram.com", "linkedin.com",
  "x.com", "twitter.com", "youtube.com", "wordpress.com", "blogspot.com", "squarespace.com", "webflow.io",
  "notion.site", "carrd.co", "weebly.com", "godaddysites.com", "myshopify.com", "linktr.ee",
];
const sharedHost = (host: string) => isFreeMailDomain(host) || SHARED_HOSTS.some((h) => host === h || host.endsWith(`.${h}`));

/** `apexrigging` for `www.apexrigging.co.za`. */
function domainLabel(host: string | null): string | null {
  if (!host) return null;
  const parts = host.split(".");
  parts.pop();
  while (parts.length > 1 && SECOND_LEVEL.has(parts[parts.length - 1]!)) parts.pop();
  return parts.pop() || null;
}

interface Indexed {
  record: CompanyRecord;
  names: Array<{ words: string[]; alias: boolean }>;
  host: string | null;
  label: string | null;
  acronym: string | null;
}

export interface CompanyIndex {
  companies: Indexed[];
  brands: Array<{ name: string; words: string[] }>;
}

/** The instance's own brands are never a client. */
export function indexCompanies(companies: readonly CompanyRecord[], brands: readonly string[] = []): CompanyIndex {
  const brandWords = brands.map((name) => ({ name, words: wordsOf(name) })).filter((b) => b.words.length > 0);
  const isBrand = (words: string[]) => brandWords.some((b) => compact(b.words) === compact(words));
  return {
    brands: brandWords,
    companies: companies
      .map((record) => {
        const site = hostOf(record.website);
        const host = site && !sharedHost(site) ? site : null;
        const acronym = companyAcronym(record.name);
        return {
          record,
          names: [
            { words: wordsOf(record.name), alias: false },
            ...(record.aliases ?? []).map((a) => ({ words: wordsOf(a), alias: true })),
          ].filter((n) => n.words.length > 0),
          host,
          // Compared run together, as names are: acme-group.co.za is "acmegroup".
          label: domainLabel(host)?.replace(/[^a-z0-9]/g, "") || null,
          acronym: acronym && acronym.length >= 3 ? acronym : null,
        };
      })
      // The instance's own company, when it is also a company row, is the house, not a client.
      .filter((c) => c.names.length > 0 && !isBrand(c.names[0]!.words)),
  };
}

function stemForMatch(name: string, isFile: boolean): string {
  const stem = isFile ? name.replace(/\.[a-z0-9]{1,5}$/i, "") : name;
  return stem
    .toLowerCase()
    .replace(/\b\d{4}-\d{2}-\d{2}\b|\b20\d{6}\b/g, " ")
    .replace(/\(\d+\)|\bcopy\b|\bv\d+\b/g, " ");
}

/** "apex rigging deck" holds "apexrigging". */
function windows(words: readonly string[]): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i < words.length; i++) {
    for (let j = i + 1; j <= Math.min(words.length, i + 8); j++) out.add(compact(words.slice(i, j)));
  }
  return out;
}

/**
 * Only a whole name (the company's own or an alias) or its website is a match. Part of a name is a
 * candidate for a person to choose, never a match: a folder that shares a company's first words, or holds
 * its name among others, is as often another company.
 */
function scoreAgainst(c: Indexed, words: readonly string[], forms: ReadonlySet<string>, runs: Set<string>, host: string | null): Candidate | null {
  const at = (score: number, how: string): Candidate => ({ id: c.record.id, name: c.record.name, score, how });
  let best: Candidate | null = null;
  const keep = (cand: Candidate) => {
    if (!best || cand.score > best.score) best = cand;
  };
  for (const n of c.names) {
    const full = compact(n.words);
    const what = n.alias ? `an alias of ${c.record.name}` : "the company's name";
    if (forms.has(full)) keep(at(1, n.alias ? `its name is ${what}` : "its name is the company's name"));
    else if (runs.has(full) && full.length >= 3) keep(at(0.6, `${what} is in its name`));
    // "apexrigging" for Apex Rigging Technologies.
    for (let k = n.words.length - 1; k >= 1; k--) {
      const lead = compact(n.words.slice(0, k));
      if (!runs.has(lead)) continue;
      if (k >= 2) keep(at(0.55, `the first ${k} words of ${n.alias ? "an alias of " : ""}${c.record.name} are in its name`));
      else if (lead.length >= 3 && !LEAD_STOPWORDS.has(lead)) keep(at(0.5, `the first word of ${n.alias ? "an alias of " : ""}${c.record.name} is in its name`));
      break;
    }
  }
  if (c.host && host === c.host) keep(at(1, `its name is the company's website, ${c.host}`));
  if (c.label && c.label.length >= 3) {
    if (forms.has(c.label)) keep(at(1, `its name is the company's website domain (${c.host})`));
    else if (words.includes(c.label)) keep(at(0.6, `the company's website domain (${c.host}) is in its name`));
  }
  if (c.acronym && words.includes(c.acronym)) keep(at(0.6, `the initials of ${c.record.name} are in its name`));
  return best;
}

/** In whole hundredths: 1 - 0.9 is 0.0999... in floating point, under a lead of 0.1. */
const hundredths = (score: number) => Math.round(score * 100);

/** At or above `MATCH_AT`, and `CLEAR_LEAD` ahead of the next. */
export function clearlyAhead(top: Candidate | undefined, next: Candidate | undefined): boolean {
  if (!top || hundredths(top.score) < hundredths(MATCH_AT)) return false;
  return !next || hundredths(top.score) - hundredths(next.score) >= hundredths(CLEAR_LEAD);
}

/** Two companies equally close are listed as candidates for a person, never chosen between. */
export function matchName(index: CompanyIndex, name: string, isFile = false): NameMatch {
  const stem = stemForMatch(name, isFile);
  const words = stem.replace(/[^\p{L}\p{N}]+/gu, " ").split(" ").filter(Boolean);
  if (words.length === 0) return { company: null, candidates: [], house: null, brand: null };
  // As it stands, and as a company name with its legal form off the end.
  const forms = new Set([compact(words), compact(wordsOf(stem))]);
  const runs = windows(words);
  const host = hostOf(name);
  const scored = index.companies
    .map((c) => scoreAgainst(c, words, forms, runs, host))
    .filter((c): c is Candidate => !!c && c.score >= CANDIDATE_AT)
    .sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
  const [top, next] = scored;
  const clear = clearlyAhead(top, next);
  const brand = index.brands.find((b) => runs.has(compact(b.words)));
  return {
    company: clear ? top! : null,
    candidates: scored.slice(0, 5),
    // House material only when no client is in the running.
    house: !clear && brand && scored.length === 0 ? brand.name : null,
    brand: brand?.name ?? null,
  };
}

/**
 * By full name, alias or website host. A name followed on the same line by a capitalised word that is not
 * its legal form is another company ("Meridian Retirement Fund Administrators" is not Meridian Retirement)
 * and is not counted.
 */
export function mentions(index: CompanyIndex, text: string): Map<string, number> {
  const said = ` ${text.toLowerCase().replace(/[^\p{L}\p{N}.@-]+/gu, " ").replace(/\s+/g, " ")} `;
  const count = (hay: string, needle: string) => {
    if (!needle.trim()) return 0;
    let n = 0;
    // Step back over the space that ends one match, since it also starts the next.
    for (let at = hay.indexOf(needle); at !== -1; at = hay.indexOf(needle, at + needle.length - 1)) n++;
    return n;
  };
  const tokens = [...text.matchAll(/[\p{L}\p{N}]+/gu)].map((m) => ({ raw: m[0], word: m[0].toLowerCase(), start: m.index!, end: m.index! + m[0].length }));
  const at = new Map<string, number[]>();
  tokens.forEach((t, i) => {
    const list = at.get(t.word);
    if (list) list.push(i);
    else at.set(t.word, [i]);
  });
  const runsOn = (key: string, i: number) => {
    const next = tokens[i];
    if (!next || !/^\p{Lu}/u.test(next.raw) || !/^[^\S\r\n]+$/u.test(text.slice(tokens[i - 1]!.end, next.start))) return false;
    return normalizeCompanyName(`${key} ${next.raw}`) !== key;
  };
  const named = (words: readonly string[]) =>
    (at.get(words[0]!) ?? []).filter((i) => words.every((w, k) => tokens[i + k]?.word === w) && !runsOn(words.join(" "), i + words.length)).length;
  const out = new Map<string, number>();
  for (const c of index.companies) {
    let n = 0;
    for (const name of c.names) {
      // Too short to count in prose ("BP").
      if (name.words.length === 1 && name.words[0]!.length < 3) continue;
      n += named(name.words);
    }
    if (c.host) n += count(said, c.host);
    if (n > 0) out.set(c.record.id, n);
  }
  return out;
}

/** Named at least `min` times and at least three times as often as any other. */
export function dominant(counts: Map<string, number>, index: CompanyIndex, min = 3): Candidate | null {
  const ranked = [...counts].sort((a, b) => b[1] - a[1]);
  const [top, next] = ranked;
  if (!top || top[1] < min || (next && top[1] < next[1] * 3)) return null;
  const record = index.companies.find((c) => c.record.id === top[0])!.record;
  return { id: record.id, name: record.name, score: 0.7, how: `named ${top[1]} times in its text${next ? `, no other company more than ${next[1]}` : ", and no other company at all"}` };
}

export function mentionCandidates(counts: Map<string, number>, index: CompanyIndex): Candidate[] {
  return [...counts]
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([id, n]) => {
      const record = index.companies.find((c) => c.record.id === id)!.record;
      return { id, name: record.name, score: 0.5, how: `named ${n} time${n === 1 ? "" : "s"} in the text` };
    });
}
