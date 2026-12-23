import type { StoredTerm } from "@/lib/db/schema/listening";

/**
 * A source's own search stems and forgives typos, so only a local match is stored. Pure.
 * A word matches between word boundaries; a domain matches its subdomains too; a handle matches the network's own
 * mention structure or the text `@handle`.
 * Scripts written without spaces between words (and Hangul, whose particles attach) need no boundary beside their own
 * letters. Arabic and Hebrew stay word-bounded.
 * A language list stops a match whose language the source states and the list does not hold; no stated language
 * passes.
 */

/** For a company account's handle, its Bluesky DID too. */
export type MatchTerm = StoredTerm & { did?: string };

export interface MatchItem {
  id: string;
  terms: readonly MatchTerm[];
  exclude: ReadonlyArray<{ v: string }>;
  languages: readonly string[];
}

export interface MatchCandidate {
  words?: string | null;
  title?: string | null;
  /** ISO 639-1, or a tag such as en-GB. */
  lang?: string | null;
  /** From the source's own structure (link facets, anchors, Reddit's url). */
  links?: readonly string[];
  /** From the source's own structure: a Bluesky handle and DID, a Mastodon full acct (user@domain). */
  mentions?: ReadonlyArray<{ handle?: string | null; acct?: string | null; did?: string | null }>;
  tags?: readonly string[];
}

export interface Match {
  item: string;
  term: string;
}

/** Soft hyphen, zero-width space, joiners, direction marks, word joiner, BOM, variation selectors, the keycap mark. */
const INVISIBLE = /[­​-‏⁠﻿︀-️⃣\u{E0100}-\u{E01EF}]/gu;

export const normalise = (text: string): string =>
  text
    .normalize("NFKC")
    // A keycap emoji (1️⃣, #️⃣) is a picture: it parts the words around it.
    .replace(/[0-9#*]\uFE0F?\u20E3/gu, " ")
    .replace(INVISIBLE, "")
    .toLowerCase()
    .replace(/i̇/gu, "i")
    .replace(/ß/gu, "ss")
    .replace(/ς/gu, "σ")
    .replace(/[‘’ʼ]/gu, "'")
    .replace(/\s+/gu, " ")
    .trim();

export function termText(t: StoredTerm): string {
  if (t.t === "phrase") return `"${t.v}"`;
  if (t.t === "hashtag") return `#${t.v.replace(/^#/u, "")}`;
  if (t.t === "handle") return `@${t.v.replace(/^@/u, "")}`;
  return t.v;
}

const WORD_CHAR = "\\p{L}\\p{N}\\p{M}";
const IS_WORD = new RegExp(`[${WORD_CHAR}]`, "u");
/** Hangul too: its particles attach to the word. */
const NO_SPACES_CLASS = "\\p{scx=Han}\\p{scx=Hiragana}\\p{scx=Katakana}\\p{scx=Thai}\\p{scx=Lao}\\p{scx=Khmer}\\p{scx=Myanmar}\\p{scx=Hangul}";
const NO_SPACES = new RegExp(`[${NO_SPACES_CLASS}]`, "u");
/** Any but those scripts' letters, which run on into the next word. */
const SPACED_WORD = `(?![${NO_SPACES_CLASS}])[${WORD_CHAR}]`;
/** Between the title and the words: not whitespace, not punctuation, not a word character, so no phrase crosses it. */
const SEPARATOR = "";
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** None beside a symbol or a no-spaces letter, and a no-spaces letter next to the term ends it. */
const before = (ch: string | undefined) => (ch && IS_WORD.test(ch) && !NO_SPACES.test(ch) ? `(?<!${SPACED_WORD})` : "");
const after = (ch: string | undefined) => (ch && IS_WORD.test(ch) && !NO_SPACES.test(ch) ? `(?!${SPACED_WORD})` : "");
const bounded = (body: string, first: string | undefined, last: string | undefined) => new RegExp(`${before(first)}${body}${after(last)}`, "u");

function wordRe(word: string): RegExp | null {
  const w = normalise(word);
  if (!w) return null;
  const chars = [...w];
  return bounded(escape(w), chars[0], chars.at(-1));
}

/** Dropped from a phrase part's edges ("Co." is "co"); a symbol stays. */
const EDGE = /^[.,;:!?"'()[\]{}…“”‘’«»]+|[.,;:!?"'()[\]{}…“”‘’«»]+$/gu;

/** Null for no letter or digit. */
function phraseRe(phrase: string): RegExp | null {
  const parts = normalise(phrase)
    .split(" ")
    .map((p) => p.replace(EDGE, ""))
    .filter(Boolean);
  if (!parts.length || !parts.some((p) => /[\p{L}\p{N}]/u.test(p))) return null;
  return bounded(parts.map(escape).join("[\\s\\p{P}]+"), [...parts[0]!][0], [...parts.at(-1)!].at(-1));
}

const hashtagRe = (tag: string) => new RegExp(`(?<![${WORD_CHAR}_#])#${escape(tag)}(?![${WORD_CHAR}_])`, "u");
const handleRe = (handle: string) => new RegExp(`(?<![${WORD_CHAR}_@.])@${escape(handle)}(?![${WORD_CHAR}_@-]|\\.[${WORD_CHAR}])`, "u");

/** Null for any scheme but http(s). */
function hostOf(link: string): string | null {
  const raw = link.trim();
  try {
    if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(raw)) {
      const url = new URL(raw);
      return /^https?:$/iu.test(url.protocol) ? url.hostname.toLowerCase().replace(/\.$/u, "") || null : null;
    }
    // mailto:, tel: and the like: a scheme with no dot before its colon.
    const colon = raw.indexOf(":");
    if (colon > 0 && /^[a-z][a-z0-9+-]*$/iu.test(raw.slice(0, colon))) return null;
    const url = new URL(`https://${raw}`);
    // An address with a user in it is an email address, not a link.
    if (url.username || url.password) return null;
    return url.hostname.toLowerCase().replace(/\.$/u, "") || null;
  } catch {
    return null;
  }
}

function linksInText(text: string): string[] {
  const found = text.match(/https?:\/\/[^\s<>"')\]]+|(?<![\p{L}\p{N}\p{M}@.\-/])(?:[\p{L}\p{N}\p{M}-]+\.)+[\p{L}]{2,}(?:\/[^\s<>"')\]]*)?/giu) ?? [];
  return found.map((l) => l.replace(/[.,;:!?]+$/u, ""));
}

const bare = (v: string, mark: string) => normalise(v).replace(new RegExp(`^${escape(mark)}`, "u"), "");
const primaryLang = (lang: string) => lang.trim().toLowerCase().split(/[-_]/u)[0] ?? "";

interface Prepared {
  text: string;
  hosts: string[];
  handles: Set<string>;
  dids: Set<string>;
  tags: Set<string>;
  lang: string | null;
}

function prepare(candidate: MatchCandidate): Prepared {
  const raw = [candidate.title ?? "", candidate.words ?? ""].join(` ${SEPARATOR} `).normalize("NFKC");
  return {
    text: normalise(raw),
    hosts: [...(candidate.links ?? []), ...linksInText(raw)].map(hostOf).filter((h): h is string => !!h),
    handles: new Set((candidate.mentions ?? []).flatMap((m) => [m.handle, m.acct]).filter((h): h is string => !!h).map((h) => bare(h, "@"))),
    dids: new Set((candidate.mentions ?? []).map((m) => m.did).filter((d): d is string => !!d)),
    tags: new Set((candidate.tags ?? []).map((t) => bare(t, "#"))),
    lang: candidate.lang ? primaryLang(candidate.lang) : null,
  };
}

function termMatches(t: MatchTerm, p: Prepared): boolean {
  if (!t.v.trim()) return false;
  switch (t.t) {
    case "word": {
      const re = wordRe(t.v);
      return re ? re.test(p.text) : false;
    }
    case "phrase": {
      const re = phraseRe(t.v);
      return re ? re.test(p.text) : false;
    }
    case "hashtag": {
      const tag = bare(t.v, "#");
      return p.tags.has(tag) || hashtagRe(tag).test(p.text);
    }
    case "domain": {
      const domain = hostOf(t.v);
      return !!domain && p.hosts.some((h) => h === domain || h.endsWith(`.${domain}`));
    }
    case "handle": {
      const handle = bare(t.v, "@");
      return p.handles.has(handle) || (!!t.did && p.dids.has(t.did)) || handleRe(handle).test(p.text);
    }
  }
}

function ruledOut(exclude: ReadonlyArray<{ v: string }>, text: string): boolean {
  return exclude.some((e) => {
    const re = phraseRe(e.v);
    return re ? re.test(text) : false;
  });
}

export function holdsPhrase(text: string, phrase: string): boolean {
  const re = phraseRe(phrase);
  return re ? re.test(normalise(text)) : false;
}

export function match(candidate: MatchCandidate, items: readonly MatchItem[]): Match[] {
  const p = prepare(candidate);
  const out: Match[] = [];
  for (const item of items) {
    if (p.lang && item.languages.length && !item.languages.some((l) => primaryLang(l) === p.lang)) continue;
    if (ruledOut(item.exclude, p.text)) continue;
    const hit = item.terms.find((t) => termMatches(t, p));
    if (hit) out.push({ item: item.id, term: termText(hit) });
  }
  return out;
}

/** A mention of one of the company's own accounts is addressed to the company. */
export function namedAccount(candidate: MatchCandidate, accounts: ReadonlyArray<{ id: string; handle: string; did?: string }>): string | null {
  const p = prepare(candidate);
  return accounts.find((a) => termMatches({ t: "handle", v: a.handle, did: a.did }, p))?.id ?? null;
}
