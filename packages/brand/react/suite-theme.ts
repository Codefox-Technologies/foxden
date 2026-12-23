/**
 * The theme a person chose, carried across the suite by a cookie on its parent domain. Each product also keeps its
 * own local copy.
 * - Only a person's choice writes it: nothing seeds it from what a product had stored.
 * - It is one of three words, or it is ignored: every host under the parent domain can read and write it.
 * - No parent domain (localhost, an IP address, a single-label host), no cookie: each product keeps its own
 * choice.
 * Every function answers null or does nothing where there is no document.
 */
export const SUITE_THEME_COOKIE = "fx-theme";

const WORDS = ["system", "light", "dark"] as const;
type Word = (typeof WORDS)[number];
const YEAR = 60 * 60 * 24 * 365;

/** `crm.example.com` shares with `admin.example.com` on `example.com`. Null where there is nothing to share on. */
export function suiteCookieDomain(hostname: string): string | null {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || /^[\d.]+$/.test(host) || host.includes(":")) return null;
  const parent = host.split(".").slice(1).join(".");
  return parent.includes(".") ? parent : null;
}

/** The word in a cookie header, or null: absent, or anything that is not one of the three. */
export function readSuiteThemeFrom(cookie: string): Word | null {
  for (const part of cookie.split(";")) {
    const [name, ...rest] = part.trim().split("=");
    if (name !== SUITE_THEME_COOKIE) continue;
    const value = rest.join("=");
    return WORDS.find((word) => word === value) ?? null;
  }
  return null;
}

export function readSuiteTheme(): Word | null {
  try {
    return typeof document === "undefined" || typeof document.cookie !== "string" ? null : readSuiteThemeFrom(document.cookie);
  } catch {
    return null;
  }
}

/** What `writeSuiteTheme` sets, as text, or null where there is no parent domain to set it on. */
export function suiteThemeCookie(pref: Word, hostname: string, secure: boolean): string | null {
  const domain = suiteCookieDomain(hostname);
  if (!domain || !WORDS.includes(pref)) return null;
  return `${SUITE_THEME_COOKIE}=${pref}; Domain=${domain}; Path=/; Max-Age=${YEAR}; SameSite=Lax${secure ? "; Secure" : ""}`;
}

export function writeSuiteTheme(pref: Word): void {
  try {
    if (typeof document === "undefined" || typeof location === "undefined") return;
    const cookie = suiteThemeCookie(pref, location.hostname, location.protocol === "https:");
    if (cookie) document.cookie = cookie;
  } catch {
    // A browser that refuses cookies keeps the product's own local choice, which was already written.
  }
}
