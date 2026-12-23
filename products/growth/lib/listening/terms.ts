import type { StoredTerm, TermKind } from "@/lib/db/schema/listening";
import { termText } from "./match";

/** Pure and client-safe, so the form draws each token with its kind exactly as the rule will store it. */

export const WATCH_LIMITS = {
  /** Each is one search on each source about every 15 minutes. */
  wordsPerItem: 20,
  wordChars: 80,
  ruleOuts: 20,
  name: 120,
} as const;

export const TERM_KIND_WORDS: Readonly<Record<TermKind, string>> = {
  word: "Word",
  phrase: "Phrase",
  hashtag: "Hashtag",
  domain: "Web address",
  handle: "Handle",
};

const HOST = /^(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}$/u;

/** Null for an empty one. Never longer than a word may be. */
export function parseTerm(token: string): StoredTerm | null {
  const raw = token.normalize("NFKC").trim().replace(/\s+/gu, " ");
  if (!raw) return null;
  const quoted = raw.match(/^["“”'‘’](.*)["“”'‘’]$/u);
  if (quoted) {
    const v = quoted[1]!.trim();
    if (!v) return null;
    return v.includes(" ") ? { t: "phrase", v } : { t: "word", v };
  }
  if (raw.startsWith("#") && !raw.includes(" ")) {
    const v = raw.slice(1);
    return v ? { t: "hashtag", v } : null;
  }
  if (raw.startsWith("@") && !raw.includes(" ")) {
    const v = raw.slice(1);
    if (!v) return null;
    // @user@server is Mastodon's; @name.domain is Bluesky's; a bare @name is any network's.
    const network = v.includes("@") ? "mastodon" : v.includes(".") ? "bluesky" : undefined;
    return network ? { t: "handle", v, network } : { t: "handle", v };
  }
  if (!raw.includes(" ")) {
    const address = raw.replace(/^[a-z][a-z0-9+.-]*:\/\//iu, "").split(/[/?#]/u)[0]!.replace(/^www\./iu, "").toLowerCase();
    if (/[./]/u.test(raw) && HOST.test(address)) return { t: "domain", v: address };
    return { t: "word", v: raw };
  }
  return { t: "phrase", v: raw };
}

export function parseTerms(tokens: readonly string[]): StoredTerm[] {
  const seen = new Set<string>();
  const out: StoredTerm[] = [];
  for (const token of tokens) {
    const t = parseTerm(token);
    if (!t) continue;
    const key = `${t.t}:${t.v.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(t);
  }
  return out;
}

export const tokenOf = (t: StoredTerm): string => termText(t);

/** A tool may name any two-letter code. */
export const LANGUAGE_CODES = ["en", "de", "fr", "es", "it", "nl", "pt", "sv", "da", "no", "fi", "pl", "cs", "tr", "el", "ru", "uk", "ar", "he", "fa", "hi", "zh", "ja", "ko", "id", "ms", "th", "vi", "af", "zu"] as const;

export function languageChoices(): Array<{ value: string; label: string }> {
  const names = new Intl.DisplayNames(["en"], { type: "language" });
  return LANGUAGE_CODES.map((code) => ({ value: code, label: `${names.of(code) ?? code} (${code})` }));
}
