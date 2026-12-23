/**
 * Knowing a person's language: only what they or their browser said. Never a guess from a name, a mail domain or an
 * address, and never from an IP address, which Growth does not read for this. Client-safe: it imports nothing.
 */

export interface LanguagesOn {
  default: string;
  on: readonly string[];
}

export function pickForContact(contact: { language: string | null }, languages: LanguagesOn): string {
  return contact.language && languages.on.includes(contact.language) ? contact.language : languages.default;
}

interface Range {
  lang: string;
  q: number;
  at: number;
}

const ALIASES: Readonly<Record<string, string>> = { nb: "no", nn: "no" };

/**
 * Best first. An entry that is not a language range is passed over, never an error; a range weighed 0 is refused by
 * the browser and left out.
 */
export function readAcceptLanguage(header: string | null | undefined): Array<{ lang: string; q: number }> {
  if (!header) return [];
  const ranges: Range[] = [];
  header
    .slice(0, 1000)
    .split(",")
    .forEach((piece, at) => {
      const [tag, ...params] = piece.split(";").map((p) => p.trim());
      if (!tag) return;
      const primary = tag === "*" ? "*" : (tag.toLowerCase().split("-")[0] ?? "");
      if (primary !== "*" && !/^[a-z]{2,3}$/.test(primary)) return;
      let q = 1;
      for (const p of params) {
        if (!/^q\s*=/i.test(p)) continue;
        q = Number(/^q\s*=\s*([0-9.]+)$/i.exec(p)?.[1] ?? NaN);
      }
      if (!Number.isFinite(q) || q < 0 || q > 1) return;
      if (q === 0) return;
      ranges.push({ lang: ALIASES[primary] ?? primary, q, at });
    });
  return ranges.sort((a, b) => b.q - a.q || a.at - b.at).map(({ lang, q }) => ({ lang, q }));
}

/**
 * The language a request asked for among `available` (those with a live page here), or `fallback` (the page's own). A
 * wildcard, no match or no header is the fallback.
 */
export function pickForRequest(header: string | null | undefined, available: readonly string[], fallback: string): string {
  for (const { lang } of readAcceptLanguage(header)) {
    if (lang === "*") return fallback;
    if (lang === fallback || available.includes(lang)) return lang;
  }
  return fallback;
}

/**
 * The query marker on a link to the base: the visitor chose the base's language on the page itself, which wins over
 * Accept-Language for that visit. No cookie; the base's canonical and alternates never carry it.
 */
export const CHOSEN_LANGUAGE = "hl";

export function chosenHref(href: string, code: string): string {
  return `${href}${href.includes("?") ? "&" : "?"}${CHOSEN_LANGUAGE}=${encodeURIComponent(code)}`;
}

export function askedLanguage(search: URLSearchParams, header: string | null | undefined, available: readonly string[], fallback: string): string {
  const chosen = (search.get(CHOSEN_LANGUAGE) ?? "").trim().toLowerCase();
  if (chosen && (chosen === fallback || available.includes(chosen))) return chosen;
  return pickForRequest(header, available, fallback);
}

/**
 * Where a base sends a visitor: the translation's own address with the query they came with (`utm_` tags, revenue's
 * handle, a sign-up's answer), without the chosen-language marker.
 */
export function sentOn(href: string, search: URLSearchParams): string {
  const kept = new URLSearchParams(search);
  kept.delete(CHOSEN_LANGUAGE);
  const query = kept.toString();
  return query ? `${href}${href.includes("?") ? "&" : "?"}${query}` : href;
}

/**
 * Whether a program asks rather than a person: a crawler, a link preview, a feed reader. It gets the page it asked
 * for, never a language's redirect, so every address a crawler is given is the one it indexes.
 */
export function readsAsProgram(userAgent: string | null | undefined): boolean {
  if (!userAgent) return true;
  return /bot|crawl|spider|slurp|preview|facebookexternalhit|embedly|curl|wget|python|httpclient|feed|monitor/i.test(userAgent);
}
