/**
 * Positioned text extraction, in the one coordinate space the fields table
 * speaks: the ROTATED pdfjs viewport at scale 1, top-left origin — exactly
 * what `page.getViewport({ scale: 1 })` gives the builder in the browser
 * (see lib/seal/transform.ts for the other half of that contract).
 *
 * Both text-driven detectors (tags, heuristics) run on this output, so the
 * pdfjs load happens once per document — and because that load is already
 * open, the page's vector marks (vector.ts) are read in the same pass and
 * ride along on `PageText`. Heuristics needs both together anyway: telling
 * a printed blank from a section divider is a question about the text
 * around the rule.
 */

import { extractPageVectors, type VecRect } from "./vector";

/** One text run as pdfjs emitted it, placed in viewport px. */
export interface TextPiece {
  str: string;
  left: number;
  top: number;
  w: number;
  h: number;
}

/** Text runs sharing a baseline, left-to-right, with their joined string. */
export interface TextLine {
  /** Concatenated `str`s — the string tag/heuristic regexes run against. */
  text: string;
  pieces: TextPiece[];
  /** `offsets[i]` is where `pieces[i]` starts inside `text`. */
  offsets: number[];
  top: number;
  bottom: number;
}

export interface PageText {
  /** 1-based. */
  page: number;
  /** Rotated viewport dimensions at scale 1. */
  vw: number;
  vh: number;
  lines: TextLine[];
  /** Long thin marks: printed blanks and section dividers (vector.ts). */
  rules: VecRect[];
  /** The same marks turned 90° — evidence of a table, never a field. */
  verticals: VecRect[];
  /** Small outlined squares: the tick box of a printed form. */
  boxes: VecRect[];
}

/**
 * 2D matrix product in PDF order, `m = a × b`. pdfjs exports `Util.transform`
 * for this, but composing it here keeps the detector off an API that is not
 * part of pdfjs's documented surface.
 */
function mul(a: number[], b: number[]): number[] {
  return [
    a[0] * b[0] + a[2] * b[1],
    a[1] * b[0] + a[3] * b[1],
    a[0] * b[2] + a[2] * b[3],
    a[1] * b[2] + a[3] * b[3],
    a[0] * b[4] + a[2] * b[5] + a[4],
    a[1] * b[4] + a[3] * b[5] + a[5],
  ];
}

/**
 * Group runs into lines. pdfjs emits a page as many small runs; a tag like
 * `{{Name;type=signature}}` is routinely split across several of them, so
 * matching has to happen on the joined line, not per run.
 *
 * Two runs share a line when their vertical centres are within half the
 * smaller run's height — tolerant of the sub-pixel baseline drift in
 * justified text, tight enough not to merge adjacent rows of a table.
 */
function groupLines(pieces: TextPiece[]): TextLine[] {
  const sorted = [...pieces].sort((a, b) => a.top - b.top || a.left - b.left);
  const lines: TextLine[] = [];
  for (const p of sorted) {
    const centre = p.top + p.h / 2;
    const line = lines.find((l) => {
      const last = l.pieces[l.pieces.length - 1];
      const lc = (l.top + l.bottom) / 2;
      return Math.abs(centre - lc) <= Math.min(p.h, last.h) / 2;
    });
    if (line) {
      line.pieces.push(p);
      line.top = Math.min(line.top, p.top);
      line.bottom = Math.max(line.bottom, p.top + p.h);
    } else {
      lines.push({ text: "", pieces: [p], offsets: [], top: p.top, bottom: p.top + p.h });
    }
  }
  for (const line of lines) {
    line.pieces.sort((a, b) => a.left - b.left);
    let text = "";
    line.offsets = line.pieces.map((p) => {
      const at = text.length;
      text += p.str;
      return at;
    });
    line.text = text;
  }
  return lines.sort((a, b) => a.top - b.top);
}

/**
 * Bounding box of `text[start, end)` within a line, in viewport px.
 *
 * Character offsets inside a run are interpolated across its width — runs
 * are single-style by construction, so linear interpolation is accurate
 * enough to place a box on the tag rather than on the whole line.
 */
export function spanRect(
  line: TextLine,
  start: number,
  end: number,
): { left: number; top: number; w: number; h: number } | null {
  let left = Infinity;
  let right = -Infinity;
  let top = Infinity;
  let bottom = -Infinity;
  line.pieces.forEach((p, i) => {
    const pStart = line.offsets[i];
    const pEnd = pStart + p.str.length;
    if (pEnd <= start || pStart >= end) return;
    const per = p.str.length > 0 ? p.w / p.str.length : 0;
    const from = Math.max(start, pStart) - pStart;
    const to = Math.min(end, pEnd) - pStart;
    left = Math.min(left, p.left + from * per);
    right = Math.max(right, p.left + to * per);
    top = Math.min(top, p.top);
    bottom = Math.max(bottom, p.top + p.h);
  });
  if (!Number.isFinite(left) || !(right > left)) return null;
  return { left, top, w: right - left, h: bottom - top };
}

/**
 * The line's text, clipped to the runs that horizontally overlap
 * [`left`, `right`).
 *
 * A two-column signature block puts both columns' captions on ONE baseline,
 * so `line.text` reads "SignatureSignature" and every label lookup that
 * uses it produces a string no `inferType` will ever recognise. The runs
 * themselves stay separate and keep their x — so a caption is recovered by
 * asking which runs sit over the blank, not by splitting the joined string.
 */
export function textIn(line: TextLine, left: number, right: number): string {
  return line.pieces
    .filter((p) => Math.min(right, p.left + p.w) - Math.max(left, p.left) > 0)
    .map((p) => p.str)
    .join("")
    .trim();
}

/**
 * Read every page's positioned text. Loaded with the legacy build and no
 * worker — the same way lib/seal's tests drive pdfjs under Node.
 *
 * This is one of the two places a product may import pdfjs directly (the other is the page renderers). It is not
 * reading text for its words, which is `@codefox/shared/files/extract`'s job: it needs where each run sits (the
 * rotated viewport transform, the drawing operators for the lines under a field), which the shared extractor
 * does not return and should not.
 */
export async function extractPageText(bytes: Buffer): Promise<PageText[]> {
  const pdfjs = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    useWorkerFetch: false,
    disableFontFace: true,
    verbosity: 0,
  });
  const pdf = await task.promise;
  try {
    const out: PageText[] = [];
    for (let n = 1; n <= pdf.numPages; n++) {
      const page = await pdf.getPage(n);
      const vp = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const pieces: TextPiece[] = [];
      for (const item of content.items) {
        if (!("str" in item) || item.str === "") continue;
        const m = mul(vp.transform as number[], item.transform);
        // m[4],m[5] is the baseline origin in device px; the run's height is
        // the transformed font size, and the glyph box sits above the
        // baseline (pdfjs's own text layer makes the same assumption).
        const h = Math.hypot(m[2], m[3]) || item.height || 0;
        if (!(h > 0)) continue;
        pieces.push({ str: item.str, left: m[4], top: m[5] - h, w: item.width, h });
      }
      const vectors = await extractPageVectors(pdfjs.OPS, page, vp.transform as number[]);
      out.push({
        page: n,
        vw: vp.width,
        vh: vp.height,
        lines: groupLines(pieces),
        ...vectors,
      });
    }
    return out;
  } finally {
    await task.destroy();
  }
}
