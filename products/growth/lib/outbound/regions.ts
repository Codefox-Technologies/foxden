import type { AddressKind } from "./rules/decide";

/** Pure and client-safe. */

/** A member state with no rule of its own follows `EU` when it is on. */
export const EU_MEMBERS: ReadonlySet<string> = new Set([
  "AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT",
  "NL", "PL", "PT", "RO", "SE", "SI", "SK",
]);

/** Codes `Intl` names that are not countries of ISO 3166-1 today. `UK` is a word for `GB`, never a code of its own. */
const NOT_COUNTRIES = new Set([
  "AC", "AN", "BU", "CP", "CQ", "CS", "DD", "DG", "DY", "EA", "EU", "EZ", "FX", "HV", "IC", "NH", "QO", "RH", "SU", "TA",
  "TP", "UK", "UN", "VD", "XA", "XB", "XK", "YD", "YU", "ZR", "ZZ",
]);

const NAME_LANGUAGES = ["en", "de", "fr", "es", "pt", "nl", "it", "af"] as const;

const ALIASES: Readonly<Record<string, string>> = {
  uk: "GB",
  "u.k.": "GB",
  britain: "GB",
  "great britain": "GB",
  england: "GB",
  scotland: "GB",
  wales: "GB",
  "northern ireland": "GB",
  "united kingdom of great britain and northern ireland": "GB",
  us: "US",
  usa: "US",
  "u.s.": "US",
  "u.s.a.": "US",
  america: "US",
  "united states of america": "US",
  rsa: "ZA",
  holland: "NL",
  "the netherlands": "NL",
  "republic of ireland": "IE",
  eire: "IE",
  "éire": "IE",
  "czech republic": "CZ",
  uae: "AE",
  "south korea": "KR",
  korea: "KR",
};

const fold = (s: string): string => s.trim().toLowerCase().replace(/\s+/g, " ");

let names: Map<string, string> | null = null;
let codes: Set<string> | null = null;

function tables(): { names: Map<string, string>; codes: Set<string> } {
  if (names && codes) return { names, codes };
  const n = new Map<string, string>();
  const c = new Set<string>();
  const english = new Intl.DisplayNames(["en"], { type: "region" });
  for (let a = 65; a <= 90; a++) {
    for (let b = 65; b <= 90; b++) {
      const code = String.fromCharCode(a, b);
      if (NOT_COUNTRIES.has(code)) continue;
      const name = english.of(code);
      if (name && name !== code) c.add(code);
    }
  }
  for (const lang of NAME_LANGUAGES) {
    const said = new Intl.DisplayNames([lang], { type: "region" });
    for (const code of c) {
      const name = said.of(code);
      if (name && !n.has(fold(name))) n.set(fold(name), code);
    }
  }
  for (const [word, code] of Object.entries(ALIASES)) n.set(fold(word), code);
  names = n;
  codes = c;
  return { names, codes };
}

/** Null for words that name no country. */
export function countryOf(words: string | null | undefined): string | null {
  if (!words) return null;
  const said = fold(words);
  if (!said) return null;
  const t = tables();
  if (/^[a-z]{2}$/.test(said)) {
    const code = said.toUpperCase();
    if (t.codes.has(code)) return code;
  }
  return t.names.get(said) ?? null;
}

/** The whole, else its last part after a comma. */
export function countryOfPlace(place: string | null | undefined): string | null {
  if (!place) return null;
  const whole = countryOf(place);
  if (whole) return whole;
  const parts = place.split(",").map((p) => p.trim()).filter(Boolean);
  return parts.length > 1 ? countryOf(parts[parts.length - 1]) : null;
}

/** A country's name in English, for a sentence about a rule written for it ("New Zealand"), or null. */
export function countryName(code: string): string | null {
  return tables().codes.has(code) ? (new Intl.DisplayNames(["en"], { type: "region" }).of(code) ?? null) : null;
}

/** They say nothing about where a person is. */
const GENERIC_COUNTRY_DOMAINS = new Set(["ai", "io", "co", "tv", "me", "fm", "ly", "gg", "to", "ws", "cc", "sh", "ac", "so", "vc", "la", "eu", "app", "dev"]);

const domainOf = (address: string): string => {
  const at = address.lastIndexOf("@");
  return (at >= 0 ? address.slice(at + 1) : address).trim().toLowerCase().replace(/\.$/, "");
};

/** Null for `.com` and the like. */
export function guessFromAddress(address: string | null | undefined): string | null {
  if (!address) return null;
  const top = domainOf(address).split(".").pop() ?? "";
  if (top === "uk") return "GB";
  if (top.length !== 2 || GENERIC_COUNTRY_DOMAINS.has(top)) return null;
  const code = top.toUpperCase();
  return tables().codes.has(code) ? code : null;
}

/**
 * An address on one is a person's own, not their company's. The families below are matched under every country domain
 * they use.
 */
const FREE_MAIL = new Set([
  "gmail.com", "googlemail.com", "icloud.com", "me.com", "mac.com", "aol.com", "msn.com", "proton.me", "protonmail.com", "pm.me",
  "tutanota.com", "tuta.io", "zoho.com", "zohomail.com", "fastmail.com", "hey.com", "mail.com", "ymail.com", "rocketmail.com",
  "web.de", "t-online.de", "freenet.de", "orange.fr", "free.fr", "laposte.net", "wanadoo.fr", "sfr.fr", "libero.it",
  "virgilio.it", "btinternet.com", "sky.com", "virginmedia.com", "talktalk.net", "ntlworld.com", "comcast.net",
  "verizon.net", "att.net", "sbcglobal.net", "bellsouth.net", "cox.net", "shaw.ca", "rogers.com", "sympatico.ca",
  "bigpond.com", "bigpond.net.au", "optusnet.com.au", "iinet.net.au", "mweb.co.za", "telkomsa.net", "vodamail.co.za",
  "mail.ru", "yandex.ru", "yandex.com", "qq.com", "163.com", "126.com", "naver.com", "seznam.cz", "wp.pl", "o2.pl", "onet.pl",
]);
const FREE_MAIL_FAMILIES = /^(hotmail|outlook|live|yahoo|gmx)\.[a-z.]+$/;

/** A company's door rather than a person. */
const ROLE_PARTS = new Set([
  "info", "information", "sales", "hello", "hi", "contact", "contactus", "enquiries", "enquiry", "inquiries", "inquiry",
  "office", "support", "help", "helpdesk", "team", "mail", "email", "marketing", "accounts", "accounting", "billing",
  "finance", "invoices", "hr", "jobs", "careers", "recruitment", "press", "media", "pr", "orders", "service",
  "customerservice", "customercare", "care", "reception", "webmaster", "postmaster", "hostmaster", "noreply", "no-reply",
  "general", "bookings", "booking", "reservations", "events", "partners", "partnerships", "purchasing", "procurement",
  "operations", "ops", "it", "security", "legal", "privacy", "compliance", "feedback", "newsletter", "studio", "shop",
  "store", "admin", "administrator",
]);

export function isFreeMail(address: string): boolean {
  const domain = domainOf(address);
  return FREE_MAIL.has(domain) || FREE_MAIL_FAMILIES.test(domain);
}

export function addressKindOf(address: string): AddressKind {
  const at = address.lastIndexOf("@");
  const local = (at >= 0 ? address.slice(0, at) : "").trim().toLowerCase().split("+")[0] ?? "";
  if (ROLE_PARTS.has(local)) return "role";
  return isFreeMail(address) ? "personal" : "named";
}

export type RegionHow = "fennec" | "company" | "phone" | "domain_guess" | "person";

/**
 * A person's own choice on the prospect first, then Fennec's country, the company's location, the phone number's
 * country, the address's country domain. Null: they follow the default rule.
 */
export function regionFrom(facts: {
  person?: string | null;
  fennecCountry?: string | null;
  companyLocation?: string | null;
  phoneCountry?: string | null;
  address?: string | null;
}): { region: string; how: RegionHow } | null {
  const person = facts.person ? countryOf(facts.person) : null;
  if (person) return { region: person, how: "person" };
  const fennec = countryOfPlace(facts.fennecCountry);
  if (fennec) return { region: fennec, how: "fennec" };
  const company = countryOfPlace(facts.companyLocation);
  if (company) return { region: company, how: "company" };
  const phone = countryOf(facts.phoneCountry);
  if (phone) return { region: phone, how: "phone" };
  const guess = guessFromAddress(facts.address);
  return guess ? { region: guess, how: "domain_guess" } : null;
}

/** Their country's own row, else `EU` for a member state while the company has an `EU` row, else the default `*`. */
export function ruleRegionFor(region: string | null | undefined, rulesOn: ReadonlySet<string>): string {
  if (region && region !== "*" && rulesOn.has(region)) return region;
  if (region && EU_MEMBERS.has(region) && rulesOn.has("EU")) return "EU";
  return "*";
}

/** A country with several zones and one not listed have none: the sequence's zone is used. */
const COUNTRY_ZONES: Readonly<Record<string, string>> = {
  GB: "Europe/London", IE: "Europe/Dublin", DE: "Europe/Berlin", FR: "Europe/Paris", NL: "Europe/Amsterdam", BE: "Europe/Brussels",
  LU: "Europe/Luxembourg", AT: "Europe/Vienna", CH: "Europe/Zurich", IT: "Europe/Rome", DK: "Europe/Copenhagen", SE: "Europe/Stockholm",
  NO: "Europe/Oslo", FI: "Europe/Helsinki", EE: "Europe/Tallinn", LV: "Europe/Riga", LT: "Europe/Vilnius", PL: "Europe/Warsaw",
  CZ: "Europe/Prague", SK: "Europe/Bratislava", HU: "Europe/Budapest", SI: "Europe/Ljubljana", HR: "Europe/Zagreb",
  RO: "Europe/Bucharest", BG: "Europe/Sofia", GR: "Europe/Athens", CY: "Asia/Nicosia", MT: "Europe/Malta", ZA: "Africa/Johannesburg",
  NZ: "Pacific/Auckland", SG: "Asia/Singapore", IN: "Asia/Kolkata", JP: "Asia/Tokyo", IL: "Asia/Jerusalem", AE: "Asia/Dubai",
  ES: "Europe/Madrid", NG: "Africa/Lagos", KE: "Africa/Nairobi", HK: "Asia/Hong_Kong",
};

export function zoneFor(region: string | null | undefined, sequenceZone: string): string {
  return (region && COUNTRY_ZONES[region.toUpperCase()]) || sequenceZone;
}
