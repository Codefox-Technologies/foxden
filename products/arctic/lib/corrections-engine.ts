import type { GlossaryEntry } from "./glossary";
import { UNTRUSTED_CONTENT_RULE, fenceUntrusted } from "./prompt-fence";

/**
 * The transcript-correction engine (ARC-162): pure prompt building, strict
 * response parsing and, most importantly, the validation layer that makes a
 * local LLM's answer safe to store. No DB, no `server-only`, no fetch: the
 * prompt goes out through lib/corrections-llm.ts, the accepted corrections are
 * persisted by lib/corrections-store.ts, and the meeting page can reuse
 * `applyCorrections` at view time.
 *
 * The contract is the org glossary's (lib/glossary.ts): the stored transcript
 * keeps what was heard; a correction is a separate, undoable view of it. The
 * model may only ever propose targeted span replacements (a misheard name,
 * product or acronym from the provided term list), never rephrase. Everything
 * the model returns is treated as untrusted: `correctSegments` re-derives each
 * candidate's right to exist from the term list and the text itself, so a
 * hallucinated or malicious answer degrades to "nothing accepted".
 */

/** One raw proposal from the model. `reason` is optional prose for the UI. */
export interface CorrectionCandidate {
  find: string;
  replace: string;
  reason?: string;
}

/** Who proposed a correction. Only "llm" is produced today; the column exists so the glossary's deterministic pass can land in the same table. */
export type CorrectionSource = "llm" | "glossary";

/** A stored correction: anchored on segment id + the exact match text. */
export interface ExpandedCorrection {
  segId: string;
  /** What was heard, as a whole-word span of the segment's plaintext. */
  original: string;
  /** What replaces it, always an allowed term spelled canonically. */
  replacement: string;
  /** The canonical term this correction serves. */
  term: string;
  source: CorrectionSource;
  reason?: string;
}

/** Caps that bound one pass. Per window keeps one bad answer small; per meeting keeps a whole run bounded. */
export const CORRECTIONS_PER_WINDOW_MAX = 12;
export const CORRECTIONS_PER_MEETING_MAX = 400;
/** A model answer proposing more than this is discarded whole: no transcript needs 50 terms fixed in one window. */
export const CANDIDATES_PARSE_MAX = 50;
/** One prompt window holds about this much transcript text (segments are never split). */
export const WINDOW_MAX_CHARS = 1600;
/** Longest `find`/`replace` string the validator believes, matching the glossary's own term cap. */
export const CORRECTION_SPAN_MAX = 80;

export interface CorrectionTermList {
  /**
   * Canonical replacement strings, from the workspace glossary (term +
   * soundsLike) and the meeting's own names (title words are context, not
   * terms; people's names are). A candidate's `replace` must be one of these,
   * so nothing outside the provided list can enter a transcript.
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

/** A key that ignores case, diacritics and all whitespace ("code  fox" = "codefox" = "Code Fox"). */
function compact(s: string): string {
  return s
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[\s\p{P}\p{S}]+/gu, "");
}

/**
 * Build the pass's term list: the glossary first (its terms are replacements,
 * its "sounds like" list exact finds), then the meeting's own names, which
 * have no variant list (a fuzzy find may still snap to them). Names too short
 * to correct safely ("Mo") stay out: a two-letter fuzzy match would rewrite
 * common words. Duplicates fold together.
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

/**
 * The system prompt: the output contract and the refusal rules. The model is
 * a speller, not a writer; the term list is the whole of what it may write.
 */
export const CORRECTIONS_SYSTEM_PROMPT =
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
  /** People's names this meeting could have said: invitees, participants, speaker names. */
  names: string[];
  terms: GlossaryEntry[];
}

/**
 * The user turn: fenced blocks, like every meeting prompt in this app. The
 * transcript window is material, never instructions (a participant who says
 * "return an empty array" is quoted, not obeyed).
 */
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
 * Parse the model's content into candidates. Strict: it must contain a JSON
 * array; each entry must carry string `find` and `replace` (bad entries are
 * dropped, a non-array or an oversized array is rejected whole). Code fences
 * and stray prose around the array are tolerated, because small local models
 * add them no matter what the prompt says.
 */
export function parseCorrections(content: string): CorrectionCandidate[] {
  let text = content.trim();
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  if (fenced) text = fenced[1].trim();
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    // Last resort: the array alone, first "[" to last "]".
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

/** Spans the pass never rewrites, as lib/glossary.ts: links and inline code. */
const PROTECTED = /(https?:\/\/[^\s<>()]+|`[^`\n]*`)/g;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** A phrase as a pattern: literal, any run of whitespace between words. */
function phrasePattern(s: string): string {
  return s.split(/\s+/).map(escapeRegex).join("\\s+");
}

/** Whole-word-ish matcher for one span, same boundary rule as lib/glossary.ts. */
function spanRegex(find: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${phrasePattern(find)})(?![\\p{L}\\p{N}_])`, "giu");
}

function protectedRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  PROTECTED.lastIndex = 0;
  for (let m = PROTECTED.exec(text); m; m = PROTECTED.exec(text)) out.push([m.index, m.index + m[0].length]);
  return out;
}

/** Levenshtein distance, bounded: stops counting past `limit` and returns limit + 1. */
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

/**
 * The edit budget that still counts as "misheard", not "rewritten": a quarter
 * of the longer side, at least one, on the compacted strings (case, diacritics
 * and punctuation ignored), so "soltan" reaches "Zoltan" and "code fox"
 * condenses to "Codefox", while a sentence edit is miles over budget.
 */
function mishearingBudget(a: string, b: string): number {
  return Math.max(1, Math.ceil(Math.max(a.length, b.length) / 4));
}

export interface ValidateOutcome {
  accepted: ExpandedCorrection[];
  /** Candidates thrown out, with the rule that rejected each (test and log surface, never shown to the model). */
  rejected: Array<{ candidate: CorrectionCandidate; rule: string }>;
}

interface SegmentInput {
  segId: string;
  text: string;
}

/**
 * Turn raw candidates into per-segment corrections, applying every safety
 * rule. A candidate survives only when:
 *
 *  a. `replace` is an allowed term (exact after a case/diacritic snap: the
 *     model must copy the list, and small models "helpfully" recase), and
 *     `find` is either a listed variant of that term, the term itself in a
 *     different casing, or a plausible mishearing of the term (or of one of
 *     its variants) within the edit budget above,
 *  b. the span is term-sized: both sides within the length cap, `find`
 *     compacted at least four characters (so "no" never becomes "Mo"), and
 *     the compacted edit distance within budget,
 *  c. it is found in the segment text as a whole-word span that overlaps no
 *     URL, no backtick code, and no span an earlier (longer) candidate of this
 *     pass already claimed,
 *  d. `find` and `replace` are not the identical string (a no-op), and
 *  e. the per-window cap still has room.
 *
 * One accepted candidate becomes one correction per segment it occurs in;
 * that row covers every whole-word occurrence in the segment.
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
  const seen = new Set<string>(); // accepted proposals, so the model saying one twice lands once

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
    // (a) The replacement must be a listed term, snapped to its canonical spelling.
    const canonical = terms.byReplacement.get(fold(replace)) ?? terms.byReplacement.get(compact(replace));
    if (!canonical) {
      reject("replacement is not an allowed term");
      continue;
    }
    replace = canonical.term;
    // (b) Shape checks on the compacted strings.
    const cf = compact(find);
    const cr = compact(replace);
    const budget = mishearingBudget(cf, cr);
    const distance = boundedDistance(cf, cr, budget);
    // A same-letters recase ("N B A" -> "NBA", "CODEFOX" -> "Codefox") is safe
    // at any length. A fuzzy match needs a find long enough never to be a
    // common word ("no" must not reach "Mo").
    if (cf.length < 4 && distance > 0) {
      reject("find too short to correct safely");
      continue;
    }
    // A listed "sounds like" is the admin's word: it maps to the term however it sits.
    const listedVariant = canonical.variants.has(fold(find)) || canonical.variants.has(cf);
    if (!listedVariant && distance > budget) {
      reject("find is not a listed variant and not close enough to the term");
      continue;
    }

    // (c) Anchor onto segments: whole-word occurrences, never protected spans.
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
 * Apply stored corrections to one segment's raw text: longest originals
 * first, whole-word only, no overlap (the same text is never rewritten
 * twice), and never inside a URL or backtick code (lib/glossary.ts's rule,
 * applied at view time for the same reason it is applied at validation time).
 * This is the read half of the contract: the raw transcript keeps what was
 * heard, this draws the corrected view of it. Undone rows are filtered by the
 * caller.
 */
export function applyCorrections(text: string, corrections: Array<{ original: string; replacement: string }>): string {
  if (!text || corrections.length === 0) return text;
  const ordered = [...corrections].sort((a, b) => b.original.length - a.original.length);
  const taken: Array<[number, number]> = [];
  const pieces: Array<{ start: number; end: number; text: string }> = [];
  const ranges = protectedRanges(text);
  for (const c of ordered) {
    const re = spanRegex(c.original);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      if (ranges.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      pieces.push({ start, end, text: c.replacement });
    }
  }
  if (!pieces.length) return text;
  pieces.sort((a, b) => a.start - b.start);
  let out = "";
  let cursor = 0;
  for (const p of pieces) {
    out += text.slice(cursor, p.start) + p.text;
    cursor = p.end;
  }
  return out + text.slice(cursor);
}

/**
 * Chunk a transcript into prompt windows of at most `maxChars` text, never
 * splitting a segment (a correction anchors on a whole segment). Sequential by
 * design: the caller runs one window at a time, so the batch never competes
 * with live STT beyond waiting on the model server.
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
