
/**
 * The sealer inverts this geometry: fields are stored as fractions of the page, top-left origin; the builder
 * works in viewport CSS px.
 */

export { defaultSizeFor } from "@/lib/documents/field-types";

/** Fractions of the page (0..1), top-left origin — the stored representation. */
export interface RectFrac {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** CSS px inside one page container — the on-screen representation. */
export interface RectPx {
  x: number;
  y: number;
  w: number;
  h: number;
}

interface ViewportLike {
  width: number;
  height: number;
}

/** Smallest storable field: resize cannot go below this. */
const MIN_W = 0.02;
const MIN_H = 0.015;

// Quantized to 6 decimals: a raw px/width double multiplied back drifts by an ulp, and the quantized value
// re-rounds to the exact source px.
const PRECISION = 1e6;
const quant = (v: number) => Math.round(v * PRECISION) / PRECISION;

/** Exact inverse of fractionToViewport for integer px. */
export function viewportToFraction(vp: ViewportLike, r: RectPx): RectFrac {
  return {
    x: quant(r.x / vp.width),
    y: quant(r.y / vp.height),
    w: quant(r.w / vp.width),
    h: quant(r.h / vp.height),
  };
}

export function fractionToViewport(vp: ViewportLike, r: RectFrac): RectPx {
  return {
    x: Math.round(r.x * vp.width),
    y: Math.round(r.y * vp.height),
    w: Math.round(r.w * vp.width),
    h: Math.round(r.h * vp.height),
  };
}

/**
 * The service refuses a rect outside the page. Snapping runs in integer hundredths so the clamp is exact and
 * the sums stay at most 1 in float.
 */
export function snap(r: RectFrac): RectFrac {
  const grid = (v: number) => Math.round(v * 100);
  const wi = Math.min(Math.max(grid(r.w), MIN_W * 100), 100);
  const hi = Math.min(Math.max(grid(r.h), MIN_H * 100), 100);
  const xi = Math.min(Math.max(grid(r.x), 0), 100 - wi);
  const yi = Math.min(Math.max(grid(r.y), 0), 100 - hi);
  return { x: xi / 100, y: yi / 100, w: wi / 100, h: hi / 100 };
}
