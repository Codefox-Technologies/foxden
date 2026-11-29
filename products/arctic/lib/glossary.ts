import type { MeetingSummary } from "./types";
import { COMMON_WORDS } from "./common-words";
import { dropTrailingS, foldLetters, fuzzyEditBudget, metaphone, withinEditDistance } from "./phonetics";

/**
 * The org's meeting glossary, as pure functions: validation, the prompt block,
 * and the deterministic spelling pass. No DB and no `server-only`, because the
 * meeting page runs the same pass over the transcript it shows.
 *
 * An admin lists the names and terms the org uses ("Codefox", "Zoltan",
 * "kubectl"), each with the ways speech recognition gets it wrong ("code fox",
 * "soltan"). Two things read it:
 *
 * - the notes and recap prompts, as a fenced "spell these exactly" block
 *   (lib/anthropic.ts), and
 * - `applyGlossary`, which swaps a listed misspelling for its term, whole words
 *   only, in the transcript on screen and in the notes Enhance writes.
 *
 * With `fuzzy` the pass also catches mishearings nobody listed: a span whose
 * metaphone key equals the term's and whose spelling sits within a tight edit
 * budget of it, so long as no word involved is a common English word
 * (lib/common-words.ts). Only that conjunction counts as high confidence;
 * anything looser rewrites words that were never names.
 *
 * The term list itself may reach beyond the admin's list: lib/meeting-terms.ts
 * derives one per meeting from the people on it. Such entries carry
 * `source: "meeting"`.
 *
 * The STT model and the bot are untouched: the stored transcript keeps what
 * was heard, and the correction is a view of it.
 */

export interface GlossaryEntry {
  term: string;
  /** Misspellings and mishearings to correct to `term`. */
  soundsLike: string[];
  note: string | null;
  /**
   * Where the entry came from. Absent for a curated entry (the admin typed
   * it, it lives in org_glossary_terms); "meeting" for one
   * lib/meeting-terms.ts derived at read time from this meeting's people.
   * Derived entries are never persisted.
   */
  source?: "curated" | "meeting";
}

export const GLOSSARY_MAX_ENTRIES = 300;
export const GLOSSARY_TERM_MAX = 80;
export const GLOSSARY_VARIANTS_MAX = 10;
export const GLOSSARY_NOTE_MAX = 200;

type Valid<T> = { ok: true; value: T } | { ok: false; error: string };

/** One line, no control characters, collapsed spaces. */
function clean(s: string): string {
  // eslint-disable-next-line no-control-regex
  return s.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
}

/**
 * Validate an untrusted list into entries. Terms are unique ignoring case; a
 * variant may belong to one term only, and is dropped when it is the term
 * itself spelled the same way (nothing to correct).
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

/**
 * The prompt's glossary block body: one line per term. Fenced by the caller
 * (lib/prompt-fence.ts) like every other block an admin or participant wrote.
 */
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

/** A phrase as a pattern: literal, any run of whitespace between words. */
function phrasePattern(s: string): string {
  return s.split(" ").map(escapeRegex).join("\\s+");
}

/**
 * The replacement for one hit. A term with any capital ("Codefox", "iPhone")
 * is a spelling and is written exactly. An all-lowercase term ("kubectl")
 * follows the shape of the text it replaces: capitalised at the start of a
 * sentence, upper case in a shouted word.
 */
function caseLike(term: string, matched: string): string {
  if (term !== term.toLowerCase()) return term;
  const letters = matched.replace(/[^\p{L}]/gu, "");
  if (letters.length > 1 && letters === letters.toUpperCase()) return term.toUpperCase();
  const first = matched.match(/\p{L}/u)?.[0];
  if (first && first !== first.toLowerCase()) return term.charAt(0).toUpperCase() + term.slice(1);
  return term;
}

export interface GlossaryMatcher {
  /** Correct one run of plain text. */
  fix(text: string): string;
}

/**
 * Folded length below which a fuzzy comparison is noise: the token and the
 * term must both be at least this long. Short real names ("Max", "Amy")
 * sit one edit from ordinary words, so only a listed `soundsLike` (or the
 * exact term) corrects them; fuzzy never touches them.
 */
export const FUZZY_MIN_LEN = 4;

/** Fuzzy replacements in one `fix()` call. A runaway fuzzy pass is a bug; the cap turns it into a partial one. */
export const FUZZY_MAX_PER_TEXT = 100;

/** A fuzzy candidate: a term, its folded spelling, under its metaphone key. */
interface FuzzyTerm {
  term: string;
  folded: string;
}

/**
 * The fuzzy candidates of a glossary: single-word terms a mishearing nobody
 * listed could land on, keyed by their metaphone key. A term is not a
 * candidate when it is a common word (lib/common-words.ts), folds shorter
 * than `FUZZY_MIN_LEN`, or shares its key with another term: two terms one
 * sound means a fuzzy hit cannot say which to write, so the key is shelved
 * (null) and only exact listing corrects those.
 */
function fuzzyIndex(entries: GlossaryEntry[]): Map<string, FuzzyTerm | null> {
  const byKey = new Map<string, FuzzyTerm | null>();
  for (const e of entries) {
    if (e.term.includes(" ")) continue; // fuzzy is single-word; a phrase is matched only as listed
    const folded = foldLetters(e.term);
    if (folded.length < FUZZY_MIN_LEN) continue;
    if (COMMON_WORDS.has(folded)) continue;
    const key = metaphone(folded);
    if (!key) continue;
    byKey.set(key, byKey.has(key) ? null : { term: e.term, folded });
  }
  return byKey;
}

/**
 * Every spelling the glossary already accounts for, folded: its terms and its
 * listed variants. A token that folds to one of these is left exactly as it
 * stands, so the pass keeps its old contract: a word the admin listed (or a
 * term spelled some way they saw) is not the fuzzy pass's to change.
 */
function knownSpellings(entries: GlossaryEntry[]): Set<string> {
  const known = new Set<string>();
  for (const e of entries) {
    known.add(foldLetters(e.term));
    for (const v of e.soundsLike) known.add(foldLetters(v));
  }
  return known;
}

/** One whole-word run of letters, with a word character on neither side ("soltan2" is no candidate). */
const FUZZY_WORD = /(?<![\p{L}\p{N}_])[\p{L}]+(?![\p{L}\p{N}_])/gu;

/**
 * Spans the pass never rewrites: links (a misheard word inside a URL is the
 * URL) and inline code.
 */
const PROTECTED = /(https?:\/\/[^\s<>()]+|`[^`\n]*`)/g;

/**
 * Build the correction pass once per glossary. The exact layer is one regex
 * over every term and variant, longest first, matched case-insensitively at
 * whole-word bounds (a letter, digit or underscore on either side is no bound,
 * so "soltan" never rewrites "soltana"). The terms are in the alternation too:
 * a term already spelled right is consumed as itself, so a variant that sits
 * inside a longer term ("Mendes" inside "Ty Mendes") can't double it, and a
 * second run changes nothing.
 *
 * On top of it, the fuzzy layer (lib/phonetics.ts) catches mishearings nobody
 * listed: a whole word whose metaphone key equals a term's AND whose spelling
 * sits within the edit budget of it, neither of them a common word. Both, or
 * nothing: phonetic equality alone accepts "sultan" for "Zoltan", the edit
 * budget alone accepts "sultana", and either half alone rewrites words that
 * were never names. Returns null only when there is nothing to do: no variant,
 * and no term the fuzzy layer could act on.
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
          if (termSet.has(m)) return m; // already spelled right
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
      // The distance runs over the spellings with one word-final "s" dropped
      // (lib/phonetics.ts): a term ending in "x" is written "ks", plurals
      // wobble, and the key equality has already refused the +s word itself.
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

/** `glossaryMatcher(entries).fix(text)`, for a one-off. */
export function applyGlossary(text: string, entries: GlossaryEntry[]): string {
  return glossaryMatcher(entries)?.fix(text) ?? text;
}

/**
 * The recap's words through the same pass. Action items keep their ids: the
 * id is what ticks and removals follow across a re-run (lib/action-items.ts).
 */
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
