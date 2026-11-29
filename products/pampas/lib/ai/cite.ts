import type { AnswerRow } from "@/lib/ai/boundary";

export type { AnswerRow } from "@/lib/ai/boundary";

const WHITESPACE = /\s/;

interface IndexedAnswer {
  /** NFC form of the stored answer — the substitution source. */
  source: string;
  /** Whitespace-collapsed, trimmed, lowercased text the match runs against. */
  haystack: string;
  /** Per haystack code unit: the [start, end) span it covers in `source`. */
  starts: number[];
  ends: number[];
}

/** Collapse an answer for case-insensitive matching, keeping a map back into the stored text. */
function indexAnswer(value: string): IndexedAnswer {
  const source = value.normalize("NFC");
  let haystack = "";
  const starts: number[] = [];
  const ends: number[] = [];
  let spaceStart = -1;
  let offset = 0;
  for (const char of source) {
    const next = offset + char.length;
    if (WHITESPACE.test(char)) {
      // A leading run never starts a span; a trailing run never flushes one.
      if (haystack.length > 0 && spaceStart === -1) spaceStart = offset;
    } else {
      if (spaceStart !== -1) {
        haystack += " ";
        starts.push(spaceStart);
        ends.push(offset);
        spaceStart = -1;
      }
      const lowered = char.toLowerCase();
      for (let unit = 0; unit < lowered.length; unit += 1) {
        haystack += lowered[unit];
        starts.push(offset);
        ends.push(next);
      }
    }
    offset = next;
  }
  return { source, haystack, starts, ends };
}

const normalise = (s: string) => indexAnswer(s).haystack;

/**
 * The stored text behind a case-insensitively matched quote, or null when the
 * quote is not a substring of the answer at all. Substituting the stored
 * casing and whitespace back keeps the surviving quote truly verbatim.
 */
function verbatimQuote(answer: IndexedAnswer, quote: string): string | null {
  const needle = normalise(quote);
  if (needle === "") return quote; // matched trivially before; nothing to locate
  const at = answer.haystack.indexOf(needle);
  if (at === -1) return null;
  return answer.source.slice(answer.starts[at], answer.ends[at + needle.length - 1]);
}

export interface CitationResult<T> { kept: T[]; dropped: number }

/**
 * Spec section 11: the server "drops anything uncited or unverifiable, visibly
 * counting what was dropped". Two independent gates, because each catches what
 * the other cannot: the referential gate kills a citation to a response we never
 * sent, and the substring gate kills an invented quote against one we did.
 */
export function verifyCitations<T extends { responseId: string; fieldKey: string; quote?: string }>(
  claims: T[],
  rows: AnswerRow[],
): CitationResult<T> {
  const byPair = new Map(rows.map((r) => [`${r.responseId} ${r.fieldKey}`, indexAnswer(r.value)]));
  const kept: T[] = [];
  for (const claim of claims) {
    const answer = byPair.get(`${claim.responseId} ${claim.fieldKey}`);
    if (answer === undefined) continue;         // uncited, or a citation we never supplied
    if (claim.quote === undefined) {            // a claim may cite without quoting
      kept.push(claim);
      continue;
    }
    const verbatim = verbatimQuote(answer, claim.quote);  // the verbatim rule
    if (verbatim === null) continue;
    kept.push(verbatim === claim.quote ? claim : { ...claim, quote: verbatim });
  }
  return { kept, dropped: claims.length - kept.length };
}
