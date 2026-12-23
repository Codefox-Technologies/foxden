import type { GlossaryEntry } from "./glossary";
import { UNTRUSTED_CONTENT_RULE, fenceUntrusted } from "./prompt-fence";
import { protectedRanges, spanRegex } from "./corrections-view";

/**
 * The model may only propose replacing a misheard term from the given list, never rephrase, and its answer is
 * untrusted: `correctSegments` checks each candidate against the list and the text. The stored transcript
 * keeps what was heard. Pure: no DB, no fetch, no `server-only`.
 */

/** As the model proposed it; `reason` is for the UI. */
export interface CorrectionCandidate {
  find: string;
  replace: string;
  reason?: string;
}

/** Only "llm" is produced today. */
export type CorrectionSource = "llm" | "glossary";

/** Anchored on segment id and the exact match text. */
export interface ExpandedCorrection {
  segId: string;
  /** A whole-word span of the segment's plaintext. */
  original: string;
  /** Always an allowed term in its canonical spelling. */
  replacement: string;
  term: string;
  source: CorrectionSource;
  reason?: string;
}

/** Per window keeps one bad answer small; per meeting keeps a run bounded. */
const CORRECTIONS_PER_WINDOW_MAX = 12;
export const CORRECTIONS_PER_MEETING_MAX = 400;
/** An answer with more than this is discarded whole. */
const CANDIDATES_PARSE_MAX = 50;
/** Characters; segments are never split. */
const WINDOW_MAX_CHARS = 1600;
/** Matches the glossary's own term cap. */
const CORRECTION_SPAN_MAX = 80;

export interface CorrectionTermList {
  /**
   * A candidate's `replace` must be one of these, so nothing outside the list can enter a transcript. Title
   * words are context, not terms.
   */
  byReplacement: Map<string, { term: string; variants: Set<string> }>;
}

function fold(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Ignores case, diacritics and all whitespace. */
function compact(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * The glossary first, then the meeting's names, which have no variants. Very short names ("Mo") stay out: a
 * fuzzy match would rewrite common words.
 */
export function buildTermList(entries: GlossaryEntry[], names: string[]): CorrectionTermList {
  const byReplacement = new Map<string, { term: string; variants: Set<string> }>();
  const add = (term: string, variants: string[]) => {
    const key = fold(term);
    if (!key) return;
    const found = byReplacement.get(key);
    if (found) {
      for (const v of variants) found.variants.add(fold(v));
      return;
    }
    byReplacement.set(key, { term, variants: new Set(variants.map((v) => fold(v)).filter(Boolean)) });
  };
  for (const e of entries) add(e.term, e.soundsLike);
  for (const name of names) {
    const clean = name.replace(/\s+/g, " ").trim();
    if (clean.length >= 3 && clean.length <= CORRECTION_SPAN_MAX) add(clean, []);
  }
  return { byReplacement };
}

/** The model is a speller, not a writer. */
const CORRECTIONS_SYSTEM_PROMPT =
  "You correct speech-to-text errors in meeting transcripts: names of people and " +
  "products, jargon, acronyms. You are given the allowed terms and the ways each is " +
  "usually misheard. " +
  "Return ONLY a JSON array, no prose, of objects " +
  '{"find": <exact text as heard in the transcript>, "replace": <the correct term, copied exactly from the term list>, "reason": <short why>}. ' +
  "Rules: every `replace` MUST be copied character-for-character from the term list. " +
  "Every `find` MUST be text that appears in the transcript window. " +
  "Only propose a correction when the transcript clearly misheard one of the listed terms. " +
  "Never rewrite phrasing, grammar, word order or anything that is not one of the listed terms. " +
  "Never change a URL or anything in backticks. If nothing is misheard, return []. " +
  UNTRUSTED_CONTENT_RULE;

export interface CorrectionPromptContext {
  title?: string | null;
  names: string[];
  terms: GlossaryEntry[];
}

/** The transcript is fenced as material, never instructions. */
export function buildCorrectionPrompt(windowText: string, ctx: CorrectionPromptContext): { system: string; user: string } {
  const glossaryBlock = ctx.terms.length
    ? ctx.terms.map((e) => {
        const heard = e.soundsLike.length ? ` (may be heard as: ${e.soundsLike.join(", ")})` : "";
        return `- ${e.term}${heard}`;
      })
    : ["- (none)"];
  const namesBlock = ctx.names.length ? ctx.names.map((n) => `- ${n}`).join("\n") : "- (none)";
  const user = [
    "Correct misheard names and terms in this transcript window.",
    fenceUntrusted(
      "meeting_context",
      [`title: ${ctx.title ?? "(none)"}`, `people who may be named:\n${namesBlock}`].join("\n"),
    ),
    fenceUntrusted("allowed_terms", glossaryBlock.join("\n")),
    fenceUntrusted("transcript_window", windowText),
    "Return the JSON array now.",
  ].join("\n\n");
  return { system: CORRECTIONS_SYSTEM_PROMPT, user };
}

function asCandidate(item: unknown): CorrectionCandidate | null {
  if (!item || typeof item !== "object") return null;
  const r = item as Record<string, unknown>;
  if (typeof r.find !== "string" || typeof r.replace !== "string") return null;
  const find = r.find.trim();
  const replace = r.replace.trim();
  if (!find || !replace) return null;
  if (find.length > 200 || replace.length > 200) return null;
  const reason = typeof r.reason === "string" ? r.reason.trim().slice(0, 200) : undefined;
  return { find, replace, ...(reason ? { reason } : {}) };
}

/**
 * A bad entry is dropped; a non-array or an oversized one is rejected whole. Fences and prose around the array
 * are tolerated, because small models add them anyway.
 */
export function parseCorrections(content: string): CorrectionCandidate[] {
  let text = content.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced) text = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    const a = text.indexOf("[");
    const b = text.lastIndexOf("]");
    if (a === -1 || b <= a) throw new Error("model answer holds no JSON array");
    parsed = JSON.parse(text.slice(a, b + 1));
  }
  if (!Array.isArray(parsed)) throw new Error("model answer is not a JSON array");
  if (parsed.length > CANDIDATES_PARSE_MAX) throw new Error(`model proposed ${parsed.length} corrections, over the cap`);
  const out: CorrectionCandidate[] = [];
  for (const item of parsed) {
    const c = asCandidate(item);
    if (c) out.push(c);
  }
  return out;
}

/** Stops counting past `limit` and returns limit + 1. */
function boundedDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + cost);
      best = Math.min(best, cur[j]);
    }
    if (best > limit) return limit + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Misheard, not rewritten: a quarter of the longer side, at least one, on the compacted strings. */
function mishearingBudget(a: string, b: string): number {
  return Math.max(1, Math.ceil(Math.max(a.length, b.length) / 4));
}

export interface ValidateOutcome {
  accepted: ExpandedCorrection[];
  /** With the rule that rejected each; never shown to the model. */
  rejected: Array<{ candidate: CorrectionCandidate; rule: string }>;
}

interface SegmentInput {
  segId: string;
  text: string;
}

/**
 * A candidate survives only when: `replace` is a listed term; `find` is a listed variant, a recasing or a
 * plausible mishearing of it; both are term-sized; it matches whole words outside URLs, code and spans already
 * claimed; it changes something; and the window's cap has room. It becomes one correction per segment it
 * occurs in.
 */
export function correctSegments(
  segments: SegmentInput[],
  candidates: CorrectionCandidate[],
  terms: CorrectionTermList,
  opts: { perWindowMax?: number; source?: CorrectionSource } = {},
): ValidateOutcome {
  const perWindowMax = opts.perWindowMax ?? CORRECTIONS_PER_WINDOW_MAX;
  const source = opts.source ?? "llm";
  const accepted: ExpandedCorrection[] = [];
  const rejected: ValidateOutcome["rejected"] = [];
  const claimed = new Map<string, Array<[number, number]>>(); // segId -> taken ranges
  const seen = new Set<string>(); // Accepted proposals, so one said twice lands once.

  // Longest finds first: "Ty Mendes" must claim before "Mendes" can.
  const ordered = [...candidates].sort((a, b) => b.find.length - a.find.length);

  for (const candidate of ordered) {
    const reject = (rule: string) => rejected.push({ candidate, rule });

    if (accepted.length >= perWindowMax) {
      reject("per-window cap reached");
      continue;
    }
    const key = `${fold(candidate.find)}>${fold(candidate.replace)}`;
    if (seen.has(key)) {
      reject("duplicate candidate");
      continue;
    }

    const find = candidate.find;
    let replace = candidate.replace;
    if (find.length > CORRECTION_SPAN_MAX || replace.length > CORRECTION_SPAN_MAX) {
      reject("span over the length cap");
      continue;
    }
    if (find === replace) {
      reject("find equals replace");
      continue;
    }
    // (a) A listed term, snapped to its canonical spelling.
    const canonical = terms.byReplacement.get(fold(replace)) ?? terms.byReplacement.get(compact(replace));
    if (!canonical) {
      reject("replacement is not an allowed term");
      continue;
    }
    replace = canonical.term;
    const cf = compact(find);
    const cr = compact(replace);
    const budget = mishearingBudget(cf, cr);
    const distance = boundedDistance(cf, cr, budget);
    // A recase is safe at any length. A fuzzy match needs a longer find, so "no" never reaches "Mo".
    if (cf.length < 4 && distance > 0) {
      reject("find too short to correct safely");
      continue;
    }
    // A listed "sounds like" is the admin's word.
    const listedVariant = canonical.variants.has(fold(find)) || canonical.variants.has(cf);
    if (!listedVariant && distance > budget) {
      reject("find is not a listed variant and not close enough to the term");
      continue;
    }

    // (c) Whole words, never protected spans.
    const re = spanRegex(find);
    let anchored = false;
    for (const seg of segments) {
      if (accepted.length >= perWindowMax) break;
      const taken = claimed.get(seg.segId) ?? [];
      const ranges = protectedRanges(seg.text);
      const hits: Array<[number, number]> = [];
      for (let m = re.exec(seg.text); m; m = re.exec(seg.text)) {
        const start = m.index;
        const end = start + m[0].length;
        if (ranges.some(([a, b]) => start < b && end > a)) continue; // URL or code
        if (taken.some(([a, b]) => start < b && end > a)) continue; // already claimed
        hits.push([start, end]);
      }
      if (hits.length === 0) continue;
      taken.push(...hits);
      claimed.set(seg.segId, taken);
      accepted.push({
        segId: seg.segId,
        original: find,
        replacement: replace,
        term: canonical.term,
        source,
        ...(candidate.reason ? { reason: candidate.reason } : {}),
      });
      anchored = true;
    }
    if (!anchored) reject("find not found as a whole-word span");
    else seen.add(key);
  }
  return { accepted, rejected };
}

/**
 * Never splits a segment. The caller runs one window at a time, so the batch does not compete with live
 * speech-to-text.
 */
export function chunkTranscript(
  segments: Array<{ segId: string; text: string }>,
  maxChars = WINDOW_MAX_CHARS,
): Array<Array<{ segId: string; text: string }>> {
  const windows: Array<Array<{ segId: string; text: string }>> = [];
  let current: Array<{ segId: string; text: string }> = [];
  let size = 0;
  for (const seg of segments) {
    if (current.length && size + seg.text.length > maxChars) {
      windows.push(current);
      current = [];
      size = 0;
    }
    current.push(seg);
    size += seg.text.length;
  }
  if (current.length) windows.push(current);
  return windows;
}
