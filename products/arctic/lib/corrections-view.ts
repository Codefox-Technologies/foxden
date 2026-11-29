/**
 * The composed transcript view (ARC-162 wiring): the two read-time layers over
 * the stored text, in one pass, with the stored corrections' spans marked for
 * the undo UI. The stored transcript keeps what was heard; this is the view:
 *
 *   1. the stored corrections (lib/corrections-store.ts), validated at
 *      acceptance time and undoable, applied first, one segment at a time,
 *      exactly as `applyCorrections` would (whole words, longest original
 *      first, never overlapping, never inside a link or backtick code), and
 *   2. the glossary and per-meeting term pass (lib/glossary.ts, fed by
 *      components/useGlossaryFix) over everything AROUND them.
 *
 * A span a correction claimed is never re-processed by the glossary layer, so
 * no text is rewritten twice; the glossary layer wins nothing back. Between
 * two corrections the glossary sees an unbroken run, so a term straddling a
 * segment boundary still corrects, exactly as the glossary-only view did.
 *
 * Pure and client-safe: no DB, no server-only. `glossaryFix` is the caller's
 * existing spelling function, so with no corrections this module's output is
 * literally that function's, unchanged: the feature being off (no LLM
 * configured, no pass ever run) is a no-op by construction.
 */

/** One stored, applied correction, as the view consumes it. */
export interface ViewCorrection {
  id: string;
  segId: string;
  original: string;
  replacement: string;
}

/** Where one correction's replacement sits in the COMPOSED text. */
export interface CorrectionMark {
  start: number;
  end: number;
  correctionId: string;
  /** What was heard, for the undo affordance's label. */
  original: string;
  replacement: string;
}

export interface ComposedTurnView {
  /** The text to render, search and copy. */
  text: string;
  /** Corrections' spans in `text`'s coordinates, in reading order. */
  marks: CorrectionMark[];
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

/** Whole-word-ish matcher for one span, the same boundary rule as lib/glossary.ts. */
function spanRegex(find: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${phrasePattern(find)})(?![\\p{L}\\p{N}_])`, "giu");
}

function protectedRanges(text: string): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  PROTECTED.lastIndex = 0;
  for (let m = PROTECTED.exec(text); m; m = PROTECTED.exec(text)) out.push([m.index, m.index + m[0].length]);
  return out;
}

interface Piece {
  start: number;
  end: number;
  replacement: string;
  correctionId: string;
  original: string;
}

/**
 * One correction's hits inside ONE segment's raw text: whole words, longest
 * originals first, no overlap (a claimed span is taken), never a URL or code.
 * Corrections are anchored per segment in the store, so the scan is too: an
 * original can never match across the join of two segments.
 */
function piecesFor(text: string, corrections: ViewCorrection[]): Piece[] {
  const taken: Array<[number, number]> = [];
  const ranges = protectedRanges(text);
  const pieces: Piece[] = [];
  for (const c of [...corrections].sort((a, b) => b.original.length - a.original.length)) {
    const re = spanRegex(c.original);
    for (let m = re.exec(text); m; m = re.exec(text)) {
      const start = m.index;
      const end = start + m[0].length;
      if (ranges.some(([a, b]) => start < b && end > a)) continue;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      pieces.push({ start, end, replacement: c.replacement, correctionId: c.id, original: c.original });
    }
  }
  pieces.sort((a, b) => a.start - b.start);
  return pieces;
}

/**
 * Compose one turn's view: `segments` in order (joined with a space, the same
 * join the transcript panes render), `corrections` the meeting's applied
 * rows, `glossaryFix` the existing glossary/term spelling function.
 */
export function composeTranscriptView(
  segments: ReadonlyArray<{ id: string; text: string }>,
  corrections: ReadonlyArray<ViewCorrection>,
  glossaryFix: (text: string) => string,
): ComposedTurnView {
  const bySeg = new Map<string, ViewCorrection[]>();
  for (const c of corrections) {
    const list = bySeg.get(c.segId);
    if (list) list.push(c);
    else bySeg.set(c.segId, [c]);
  }

  // Layer 1: corrections over the raw segments, building the intermediate
  // text (what was heard, with replacements in) and the marks' spans in it.
  let intermediate = "";
  const marks: CorrectionMark[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    const pieces = piecesFor(seg.text, bySeg.get(seg.id) ?? []);
    if (pieces.length === 0) {
      intermediate += seg.text;
    } else {
      let cursor = 0;
      for (const p of pieces) {
        intermediate += seg.text.slice(cursor, p.start);
        const start = intermediate.length;
        intermediate += p.replacement;
        marks.push({ start, end: intermediate.length, correctionId: p.correctionId, original: p.original, replacement: p.replacement });
        cursor = p.end;
      }
      intermediate += seg.text.slice(cursor);
    }
    if (i < segments.length - 1) intermediate += " ";
  }

  // Layer 2: the glossary pass over everything a correction did not claim.
  if (marks.length === 0) return { text: glossaryFix(intermediate), marks };
  let text = "";
  const placed: CorrectionMark[] = [];
  let prev = 0;
  for (const m of marks) {
    text += glossaryFix(intermediate.slice(prev, m.start));
    const start = text.length;
    text += m.replacement;
    placed.push({ ...m, start, end: text.length });
    prev = m.end;
  }
  text += glossaryFix(intermediate.slice(prev));
  return { text, marks: placed };
}
