import type { MeetingSummary } from "./types";
import { COMMON_WORDS } from "./common-words";
import { dropTrailingS, foldLetters, fuzzyEditBudget, metaphone, withinEditDistance } from "./phonetics";

/**
 * Pure, because the meeting page runs the same pass over the transcript it shows. The stored transcript keeps
 * what was heard; a correction is only a view of it. The fuzzy pass needs all three to agree: the same
 * metaphone key, a tight edit budget, and no common English word. Anything looser rewrites words that were
 * never names.
 */

export interface GlossaryEntry {
  term: string;
  /** Mishearings to correct to `term`. */
  soundsLike: string[];
  note: string | null;
  /**
   * Absent for a curated entry; "meeting" for one derived at read time from this meeting's people, which is
   * never stored.
   */
  source?: "curated" | "meeting";
}

export const GLOSSARY_MAX_ENTRIES = 300;
export const GLOSSARY_TERM_MAX = 80;
export const GLOSSARY_VARIANTS_MAX = 10;
export const GLOSSARY_NOTE_MAX = 200;

type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

/** One line, no control characters. */
function clean(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Terms are unique ignoring case; a variant belongs to one term only, and is dropped when it is the term
 * itself.
 */
export function validateGlossary(raw: unknown): Valid<GlossaryEntry[]> {
  if (!Array.isArray(raw)) return { ok: false, error: "Send entries as a list." };
  if (raw.length > GLOSSARY_MAX_ENTRIES) {
    return { ok: false, error: `A glossary holds at most ${GLOSSARY_MAX_ENTRIES} terms.` };
  }
  const out: GlossaryEntry[] = [];
  const terms = new Set<string>();
  const variants = new Map<string, string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") return { ok: false, error: "Each entry needs a term." };
    const r = item as Record<string, unknown>;
    const term = typeof r.term === "string" ? clean(r.term) : "";
    if (!term) return { ok: false, error: "Each entry needs a term." };
    if (term.length > GLOSSARY_TERM_MAX) {
      return { ok: false, error: `"${term.slice(0, 20)}…" is over ${GLOSSARY_TERM_MAX} characters.` };
    }
    const key = term.toLowerCase();
    if (terms.has(key)) return { ok: false, error: `"${term}" is listed twice.` };
    terms.add(key);

    const rawVariants = r.soundsLike === undefined || r.soundsLike === null ? [] : r.soundsLike;
    if (!Array.isArray(rawVariants) || !rawVariants.every((v) => typeof v === "string")) {
      return { ok: false, error: `"Sounds like" for "${term}" must be a list of words.` };
    }
    const soundsLike: string[] = [];
    for (const v of rawVariants as string[]) {
      const variant = clean(v);
      if (!variant || variant === term) continue;
      if (variant.length > GLOSSARY_TERM_MAX) {
        return { ok: false, error: `A "sounds like" for "${term}" is over ${GLOSSARY_TERM_MAX} characters.` };
      }
      const vk = variant.toLowerCase();
      const owner = variants.get(vk);
      if (owner !== undefined && owner !== key) {
        return { ok: false, error: `"${variant}" is listed under two terms.` };
      }
      if (owner === key) continue;
      variants.set(vk, key);
      soundsLike.push(variant);
    }
    if (soundsLike.length > GLOSSARY_VARIANTS_MAX) {
      return { ok: false, error: `"${term}" has more than ${GLOSSARY_VARIANTS_MAX} "sounds like" entries.` };
    }

    const note = typeof r.note === "string" ? clean(r.note) : "";
    if (note.length > GLOSSARY_NOTE_MAX) {
      return { ok: false, error: `The note on "${term}" is over ${GLOSSARY_NOTE_MAX} characters.` };
    }
    out.push({ term, soundsLike, note: note || null });
  }
  // A variant that is another entry's term would rewrite that term.
  for (const [vk, owner] of variants) {
    if (terms.has(vk) && vk !== owner) {
      return { ok: false, error: `"${vk}" is a term of its own, so it can't be a "sounds like" of another.` };
    }
  }
  return { ok: true, value: out };
}

/** Must be fenced by the caller, like every block a person wrote. */
export function glossaryPromptLines(entries: GlossaryEntry[]): string {
  return entries
    .map((e) => {
      const heard = e.soundsLike.length ? ` (may be heard as: ${e.soundsLike.join(", ")})` : "";
      const note = e.note ? ` — ${e.note}` : "";
      return `- ${e.term}${heard}${note}`;
    })
    .join("\n");
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phrasePattern(s: string): string {
  return s.split(" ").map(escapeRegex).join("\\s+");
}

/** A term with any capital is written exactly. An all-lowercase one follows the shape of the text it replaces. */
function caseLike(term: string, matched: string): string {
  if (term !== term.toLowerCase()) return term;
  const letters = matched.replace(/[^\p{L}]/gu, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return term.toUpperCase();
  const first = matched.match(/\p{L}/u)?.[0];
  if (first && first !== first.toLowerCase()) return term.charAt(0).toUpperCase() + term.slice(1);
  return term;
}

export interface GlossaryMatcher {
  fix(text: string): string;
}

/** Short names ("Max", "Amy") sit one edit from ordinary words, so only a listed form corrects them. */
const FUZZY_MIN_LEN = 4;

/** Per `fix()` call. A runaway pass is a bug; the cap makes it a partial one. */
const FUZZY_MAX_PER_TEXT = 100;

interface FuzzyTerm {
  term: string;
  folded: string;
}

/**
 * Keyed by metaphone key. Not a common word, not shorter than `FUZZY_MIN_LEN`, and null when two terms share a
 * key, because a hit could not say which to write.
 */
function fuzzyIndex(entries: GlossaryEntry[]): Map<string, FuzzyTerm | null> {
  const byKey = new Map<string, FuzzyTerm | null>();
  for (const e of entries) {
    if (e.term.includes(" ")) continue; // Single words only: a phrase is matched only as listed.
    const folded = foldLetters(e.term);
    if (folded.length < FUZZY_MIN_LEN) continue;
    if (COMMON_WORDS.has(folded)) continue;
    const key = metaphone(folded);
    if (!key) continue;
    byKey.set(key, byKey.has(key) ? null : { term: e.term, folded });
  }
  return byKey;
}

/** Terms and listed variants, folded: the fuzzy pass leaves these alone. */
function knownSpellings(entries: GlossaryEntry[]): Set<string> {
  const known = new Set<string>();
  for (const e of entries) {
    known.add(foldLetters(e.term));
    for (const v of e.soundsLike) known.add(foldLetters(v));
  }
  return known;
}

/** With no word character on either side ("soltan2" is no candidate). */
const FUZZY_WORD = /(?<![\p{L}\p{N}_])[\p{L}]+(?![\p{L}\p{N}_])/gu;

/** Links and inline code are never rewritten. */
const PROTECTED = /(https?:\/\/[^\s<>()]+|`[^`\n]*`)/g;

/**
 * Exact first: one regex over every term and variant, longest first, whole words. Terms are in it too, so one
 * already spelled right is consumed as itself: a variant inside a longer term cannot double it, and a second
 * run changes nothing. Then the fuzzy layer. Null when there is nothing to do.
 */
export function glossaryMatcher(entries: GlossaryEntry[]): GlossaryMatcher | null {
  const variantTo = new Map<string, string>();
  const termSet = new Set<string>();
  const phrases: string[] = [];
  for (const e of entries) {
    termSet.add(e.term);
    phrases.push(e.term);
    for (const v of e.soundsLike) {
      if (!variantTo.has(v.toLowerCase())) variantTo.set(v.toLowerCase(), e.term);
      phrases.push(v);
    }
  }
  const fuzzy = fuzzyIndex(entries);
  if (variantTo.size === 0 && fuzzy.size === 0) return null;
  const known = knownSpellings(entries);
  const unique = [...new Set(phrases)].sort((a, b) => b.length - a.length);
  const re = unique.length
    ? new RegExp(
        `(?<![\\p{L}\\p{N}_])(?:${unique.map(phrasePattern).join("|")})(?![\\p{L}\\p{N}_])`,
        "giu",
      )
    : null;

  const fixPlain = (text: string, budget: { n: number }): string => {
    let out = re
      ? text.replace(re, (m) => {
          if (termSet.has(m)) return m;
          const term = variantTo.get(m.replace(/\s+/g, " ").toLowerCase());
          return term === undefined ? m : caseLike(term, m);
        })
      : text;
    if (fuzzy.size === 0) return out;
    out = out.replace(FUZZY_WORD, (word) => {
      if (budget.n <= 0) return word;
      const folded = foldLetters(word);
      if (folded.length < FUZZY_MIN_LEN) return word;
      if (known.has(folded)) return word; // a term or a listed spelling, however cased: not ours to change
      if (COMMON_WORDS.has(folded)) return word; // "Marc" never rewires "mark"
      const cand = fuzzy.get(metaphone(folded));
      if (!cand) return word;
      // One final "s" is dropped from both spellings, because plurals and a term ending in "x" ("ks") wobble.
      const a = dropTrailingS(folded);
      const b = dropTrailingS(cand.folded);
      if (!withinEditDistance(a, b, fuzzyEditBudget(Math.max(a.length, b.length)))) return word;
      budget.n -= 1;
      return caseLike(cand.term, word);
    });
    return out;
  };

  return {
    fix(text: string): string {
      if (!text) return text;
      const budget = { n: FUZZY_MAX_PER_TEXT };
      return text
        .split(PROTECTED)
        .map((part, i) => (i % 2 === 1 ? part : fixPlain(part, budget)))
        .join("");
    },
  };
}

export function applyGlossary(text: string, entries: GlossaryEntry[]): string {
  return glossaryMatcher(entries)?.fix(text) ?? text;
}

/** Action items keep their ids: ticks and removals follow them across a re-run. */
export function applyGlossaryToSummary(summary: MeetingSummary, entries: GlossaryEntry[]): MeetingSummary {
  const m = glossaryMatcher(entries);
  if (!m) return summary;
  return {
    ...summary,
    tldr: m.fix(summary.tldr),
    decisions: summary.decisions.map((d) => m.fix(d)),
    topics: summary.topics.map((t) => m.fix(t)),
    actionItems: summary.actionItems.map((a) => ({
      ...a,
      text: m.fix(a.text),
      ...(a.owner ? { owner: m.fix(a.owner) } : {}),
    })),
  };
}
