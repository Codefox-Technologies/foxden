/**
 * In the fields table's coordinate space: the rotated pdfjs viewport at scale 1, top-left origin (see
 * lib/seal/transform.ts). The page's vector marks are read in the same pass, because telling a blank from a
 * divider needs the text around the rule.
 */

import { extractPageVectors, mul, type VecRect } from "./vector";

interface TextPiece {
  str: string;
  left: number;
  top: number;
  w: number;
  h: number;
}

export interface TextLine {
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
  /** Long thin marks: printed blanks and section dividers. */
  rules: VecRect[];
  /** Vertical marks: evidence of a table, never a field. */
  verticals: VecRect[];
  boxes: VecRect[];
}

/**
 * pdfjs splits a tag like `{{Name;type=signature}}` across several runs, so matching has to happen on the
 * joined line. Two runs share a line when their vertical centres are within half the smaller run's height:
 * tolerant of baseline drift, tight enough not to merge table rows.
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
 * Offsets inside a run are interpolated across its width, which is accurate enough because a run has one
 * style.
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
 * A two-column signature block puts both captions on one baseline, so `line.text` reads "SignatureSignature".
 * Ask which runs sit over the blank instead.
 */
export function textIn(line: TextLine, left: number, right: number): string {
  return line.pieces
    .filter((p) => Math.min(right, p.left + p.w) - Math.max(left, p.left) > 0)
    .map((p) => p.str)
    .join("")
    .trim();
}

/**
 * Legacy build, no worker. Uses pdfjs directly, not `@codefox/shared/files/read-document`, because it needs
 * where each run sits and the drawing operators.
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
        // m[4],m[5] is the baseline origin; the run's height is the font size and the box sits above the baseline, as
        // pdfjs's own text layer assumes.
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
