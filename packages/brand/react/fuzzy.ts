/**
 * The suite's one fuzzy matcher — what every palette, search box and picker
 * ranks with.
 *
 * Two products had written a serious one and they had each solved half the
 * problem. Communications' (`lib/client/commands.ts`) forgave typos
 * ("recieve", "namibai"), folded accents so "jose" finds José, and matched
 * long secondary fields strictly so a preview's scattered letters could not
 * drag a row in. Pulse's (`lib/fuzzy.ts`) read camelCase and letter/digit
 * changes as word starts ("ci34" lights CI-34), looked ahead for a word
 * start rather than settling for a mid-word letter ("cb" is the C and the B
 * of "Company board"), and let a whole-string hit win outright. Communications'
 * was the base because typo tolerance and accent folding are the parts a user
 * notices missing; Pulse's boundary rules are merged into it. Pampas' quick
 * insert (word-prefix only) and Admin's console search (plain substring) are
 * strictly weaker and now call this.
 *
 * Each space-separated term has to land somewhere, tried in order of trust: a
 * straight substring (best at a word start), the term's letters in order
 * ("knw" → Knowledge), then a word within one or two typos of it. Shorter
 * candidates win ties. Pure and dependency-free: a few thousand candidates per
 * keystroke has to stay well under a frame, and a test calls it without a DOM.
 */

export type FuzzyMatch = {
  score: number;
  /** Offsets into the candidate that matched, for highlighting. */
  marks: number[];
};

const SEPARATOR = /[\s\-_/.@'’()[\],:;|+&#]/;
const DIGIT = /\d/;

/**
 * Lower-cased with accents folded, one character per UTF-16 unit, so an
 * offset into the folded string is an offset into the original and a
 * highlight lands on the right letters.
 */
export function fold(text: string): string {
  let out = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    out += ch.normalize("NFD")[0]!.toLowerCase()[0] ?? ch;
  }
  return out;
}

type Prepared = { text: string; lower: string };
const prepare = (text: string): Prepared => ({ text, lower: fold(text) });

const terms = (query: string) => fold(query).trim().split(/\s+/).filter(Boolean);

/** Separated words only — what the typo pass walks. */
const wordStart = (lower: string, at: number) => at === 0 || SEPARATOR.test(lower[at - 1]!);

/** A word start for scoring: after a separator, a camelCase hump, or a letter/digit change. */
function boundary({ text, lower }: Prepared, at: number): boolean {
  if (wordStart(lower, at)) return true;
  const prev = text[at - 1]!;
  const cur = text[at]!;
  if (prev !== prev.toUpperCase() && cur !== cur.toLowerCase()) return true;
  return DIGIT.test(lower[at - 1]!) !== DIGIT.test(lower[at]!);
}

// Optimal string alignment: insertions, deletions, substitutions and one
// adjacent swap each cost 1. Gives up past `limit`.
function distance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  const rows: number[][] = [];
  for (let i = 0; i <= a.length; i++) {
    rows[i] = [i];
    let best = i;
    for (let j = 1; j <= b.length; j++) {
      if (i === 0) {
        rows[0]![j] = j;
        continue;
      }
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let d = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        d = Math.min(d, rows[i - 2]![j - 2]! + 1);
      rows[i]![j] = d;
      best = Math.min(best, d);
    }
    if (i > 0 && best > limit) return limit + 1;
  }
  return rows[a.length]![b.length]!;
}

// `loose` allows the scattered-letters match. Across a long preview almost
// any three letters appear in order, so long secondary fields match strictly.
function matchTerm(term: string, field: Prepared, loose: boolean): FuzzyMatch | null {
  const { lower } = field;
  let at = lower.indexOf(term);
  if (at !== -1) {
    for (let next = at; next !== -1; next = lower.indexOf(term, next + 1))
      if (boundary(field, next)) {
        at = next;
        break;
      }
    const marks = Array.from({ length: term.length }, (_, i) => at + i);
    let score = term.length * 8 + (boundary(field, at) ? 12 : 0) + (at === 0 ? 4 : 0);
    if (term.length === lower.length) score += 20;
    return { score, marks };
  }
  if (loose) {
    let score = 0;
    let last = -1;
    const marks: number[] = [];
    for (let i = 0; i < lower.length && marks.length < term.length; i++) {
      const want = term[marks.length]!;
      if (lower[i] !== want) continue;
      // Prefer a word start close ahead over a mid-word hit: "cb" should
      // light the C and the B of "Company board", not "Co" + "b".
      if (last !== i - 1 && !boundary(field, i)) {
        const ahead = lower.indexOf(want, i + 1);
        if (ahead !== -1 && ahead - i < 12 && boundary(field, ahead)) continue;
      }
      score += 1;
      if (last === i - 1) score += 5;
      if (boundary(field, i)) score += 6;
      if (last !== -1) score -= Math.min(3, (i - last - 1) * 0.25);
      last = i;
      marks.push(i);
    }
    if (marks.length === term.length) return { score, marks };
  }
  // Below five letters a typo is a different word ("hour" and "your").
  if (term.length < 5) return null;
  const limit = term.length >= 8 ? 2 : 1;
  let best: FuzzyMatch | null = null;
  for (let i = 0; i < lower.length; i++) {
    if (!wordStart(lower, i) || SEPARATOR.test(lower[i]!)) continue;
    let end = i;
    while (end < lower.length && !SEPARATOR.test(lower[end]!)) end++;
    const word = lower.slice(i, end);
    // The whole word, or its start when the term is a half-typed prefix.
    for (const candidate of new Set([word, word.slice(0, term.length)])) {
      const d = distance(term, candidate, limit);
      if (d > limit) continue;
      const score = term.length * 4 - d * 8;
      if (!best || score > best.score)
        best = { score, marks: Array.from({ length: candidate.length }, (_, k) => i + k) };
    }
    i = end;
  }
  return best;
}

/** Every term against one string; null unless all of them land. */
export function fuzzyMatch(query: string, text: string, loose = true): FuzzyMatch | null {
  const field = prepare(text);
  let score = 0;
  const marks: number[] = [];
  for (const term of terms(query)) {
    const match = matchTerm(term, field, loose);
    if (!match) return null;
    score += match.score;
    marks.push(...match.marks);
  }
  return { score, marks };
}

/** A score for sorting, shorter strings ahead on ties; null for no match, 0 for an empty query. */
export function fuzzyScore(query: string, text: string): number | null {
  if (!terms(query).length) return 0;
  const match = fuzzyMatch(query, text);
  return match && match.score - Math.min(10, text.length / 20);
}

/** A secondary field this short is a name, a ref or a tag, not prose: it may match loosely. */
const SHORT_FIELD = 20;

/**
 * One candidate described by several fields. The first is the one shown, at
 * full weight and the only one highlighted; the rest (an email, a ref, a
 * subject, keywords) are worth 0.6 of a hit. Each term finds its own best
 * field, so "anselm hours" is Anselm's question about opening hours and "ci
 * pay" is the ref and the title.
 */
export function matchFields(query: string, fields: readonly string[]): FuzzyMatch | null {
  const list = terms(query);
  const [first = "", ...others] = fields;
  if (!list.length) return { score: 0, marks: [] };
  const primary = prepare(first);
  const rest = others.map(prepare);
  let score = -Math.min(10, first.length / 20);
  const marks = new Set<number>();
  for (const term of list) {
    const head = matchTerm(term, primary, true);
    let best = head?.score ?? -Infinity;
    let onPrimary = !!head;
    for (const field of rest) {
      const hit = matchTerm(term, field, field.lower.length <= SHORT_FIELD);
      if (hit && hit.score * 0.6 > best) {
        best = hit.score * 0.6;
        onPrimary = false;
      }
    }
    if (best === -Infinity) return null;
    score += best;
    if (onPrimary) for (const i of head!.marks) marks.add(i);
  }
  return { score, marks: [...marks].sort((a, b) => a - b) };
}

/** Ranks by `matchFields`, best first, keeping input order on ties; drops non-matches. */
export function rankFuzzy<T>(query: string, items: readonly T[], fields: (item: T) => readonly string[]): T[] {
  if (!terms(query).length) return [...items];
  return items
    .flatMap((item, index) => {
      const match = matchFields(query, fields(item));
      return match ? [{ item, index, score: match.score }] : [];
    })
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map((row) => row.item);
}
