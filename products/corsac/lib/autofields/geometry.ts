import type { FracRect, PageGeometry } from "@/lib/seal/transform";

/**
 * The inverse of lib/seal/transform's `fieldUserRect`, so a widget lands where the sealer will stamp it: PDF
 * user space (bottom-left origin) to fractions of the rotated pdfjs viewport (top-left origin).
 */

/** Bottom-left origin: pdf-lib's `getRectangle()` shape. */
interface UserRect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Must match PRECISION in builder-logic.ts. */
const PRECISION = 1e6;
const quant = (v: number) => Math.round(v * PRECISION) / PRECISION;

/** Inverts the rotation table in transform.ts: under 90 and 270 the page is turned, so w and h swap. */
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

/** Top-left origin, scale 1. */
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
 * A widget can sit a hair outside the CropBox, and `addField` refuses anything out of bounds. Null when no
 * positive box is left: the caller drops it rather than failing the batch.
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

export function iou(a: FracRect, b: FracRect): number {
  const ix = Math.max(0, Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x));
  const iy = Math.max(0, Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y));
  const inter = ix * iy;
  if (inter <= 0) return 0;
  return inter / (a.w * a.h + b.w * b.h - inter);
}
