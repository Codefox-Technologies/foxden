import type { FracRect, PageGeometry } from "@/lib/seal/transform";

/**
 * The inverse of lib/seal/transform's `fieldUserRect`.
 *
 * Detection reads geometry the other way round from the sealer: an AcroForm
 * widget's /Rect arrives in PDF **user space** (bottom-left origin), and the
 * fields table wants fractions of the ROTATED pdfjs viewport (top-left
 * origin, spec §4). This module closes that loop, so a widget lands exactly
 * where the builder would have drawn it — and where the sealer will stamp it.
 *
 * The round-trip against `fieldUserRect` is asserted for all four rotations
 * in geometry.test.ts; that test is the contract, not the comment.
 */

/** User-space rect, bottom-left origin — pdf-lib's `getRectangle()` shape. */
export interface UserRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Fractions are quantized like the builder's (builder-logic.ts PRECISION). */
const PRECISION = 1e6;
const quant = (v: number) => Math.round(v * PRECISION) / PRECISION;

/**
 * User-space rect → fractional viewport rect. Inverts the rotation table in
 * transform.ts: under 90/270 the viewport's width comes from the user rect's
 * HEIGHT (the page is turned), which is why w/h swap in those two arms.
 */
export function userRectToFraction(geo: PageGeometry, r: UserRect): FracRect {
  let left: number;
  let top: number;
  let w: number;
  let h: number;
  switch (geo.rot) {
    case 0:
      left = r.x - geo.x0;
      top = geo.y1 - r.y - r.h;
      w = r.w;
      h = r.h;
      break;
    case 90:
      left = r.y - geo.y0;
      top = r.x - geo.x0;
      w = r.h;
      h = r.w;
      break;
    case 180:
      left = geo.x1 - r.x - r.w;
      top = r.y - geo.y0;
      w = r.w;
      h = r.h;
      break;
    case 270:
      left = geo.y1 - r.y - r.h;
      top = geo.x1 - r.x - r.w;
      w = r.h;
      h = r.w;
      break;
  }
  return {
    x: quant(left / geo.vw),
    y: quant(top / geo.vh),
    w: quant(w / geo.vw),
    h: quant(h / geo.vh),
  };
}

/** Viewport px rect (top-left origin, scale 1) → fractions. */
export function viewportRectToFraction(
  vw: number,
  vh: number,
  r: { left: number; top: number; w: number; h: number },
): FracRect {
  return {
    x: quant(r.left / vw),
    y: quant(r.top / vh),
    w: quant(r.w / vw),
    h: quant(r.h / vh),
  };
}

/**
 * Clamp a rect fully inside the page. Detection sources are not as tidy as
 * the builder's drag: a widget can sit a hair outside the CropBox, and a
 * text run at the page edge can round past 1.0. `addField` refuses anything
 * out of bounds (InvalidFieldError), so a candidate that cannot be clamped
 * to a positive box is dropped by the caller rather than failing the batch.
 */
export function clampRect(r: FracRect): FracRect | null {
  const x = Math.min(Math.max(r.x, 0), 1);
  const y = Math.min(Math.max(r.y, 0), 1);
  const w = Math.min(r.w, 1 - x);
  const h = Math.min(r.h, 1 - y);
  if (!(w > 0) || !(h > 0)) return null;
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h))
    return null;
  return { x: quant(x), y: quant(y), w: quant(w), h: quant(h) };
}

/** Intersection-over-union of two fractional rects — 0 when disjoint. */
export function iou(a: FracRect, b: FracRect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  return inter / (a.w * a.h + b.w * b.h - inter);
}
