/**
 * Two layers over the stored text: the stored corrections first, then the glossary pass (`glossaryFix`) over
 * everything around them, never inside them, so no text is rewritten twice. With no corrections the output is
 * `glossaryFix`'s own. Client-safe.
 */

export interface ViewCorrection {
  id: string;
  segId: string;
  original: string;
  replacement: string;
}

/** In the composed text. */
export interface CorrectionMark {
  start: number;
  end: number;
  correctionId: string;
  original: string;
  replacement: string;
}

export interface ComposedTurnView {
  text: string;
  /** In `text`'s coordinates, in reading order. */
  marks: CorrectionMark[];
}

/** Links and inline code are never rewritten, as in lib/glossary.ts. */
const PROTECTED = /(https?:\/\/[^\s<>()]+|`[^`\n]*`)/g;

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phrasePattern(s: string): string {
  return s.split(/\s+/).map(escapeRegex).join("\\s+");
}

/** The boundary rule of lib/glossary.ts. lib/corrections-engine.ts validates against the same spans. */
export function spanRegex(find: string): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}_])(?:${phrasePattern(find)})(?![\\p{L}\\p{N}_])`, "giu");
}

export function protectedRanges(text: string): Array<[number, number]> {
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
 * Scanned per segment, as corrections are stored: an original never matches across two segments. Longest
 * first, no overlap, never a URL or code.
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

/** Segments are joined with a space, the join the transcript panes render. */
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

  // Layer 2: the glossary over everything a correction did not claim.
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
