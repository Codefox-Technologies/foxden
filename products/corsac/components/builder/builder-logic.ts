
/**
 * Pure builder geometry shared by the authoring UI. No React, no fetch —
 * unit-tested directly (builder-logic.test.ts). This is the golden contract
 * Plan 3's sealer inverts: fields live in the database as fractions of the
 * page (top-left origin, spec §4); the builder works in viewport CSS px.
 */

// Re-exported so the builder keeps one import for its geometry helpers.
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

export interface ViewportLike {
  width: number;
  height: number;
}

/** Placement grid: hundredths of the page. */
export const GRID = 0.01;
/** Smallest storable field (fractions) — resize can't go below this. */
export const MIN_W = 0.02;
export const MIN_H = 0.015;

// Fractions are quantized to 6 decimals: a raw px/width double multiplied
// back by width drifts off by an ulp, but the quantized value re-rounds to
// the exact source px for any viewport narrower than ~500k px (verified by
// the round-trip sweep in builder-logic.test.ts).
const PRECISION = 1e6;
const quant = (v: number) => Math.round(v * PRECISION) / PRECISION;

/** Viewport px → page fractions. Exact inverse of fractionToViewport for integer px. */
export function viewportToFraction(vp: ViewportLike, r: RectPx): RectFrac {
  return {
    x: quant(r.x / vp.width),
    y: quant(r.y / vp.height),
    w: quant(r.w / vp.width),
    h: quant(r.h / vp.height),
  };
}

/** Page fractions → viewport px (rounded to whole CSS px). */
export function fractionToViewport(vp: ViewportLike, r: RectFrac): RectPx {
  return {
    x: Math.round(r.x * vp.width),
    y: Math.round(r.y * vp.height),
    w: Math.round(r.w * vp.width),
    h: Math.round(r.h * vp.height),
  };
}

/**
 * Snap a rect to the 0.01 grid and clamp it fully inside the page:
 * w/h ≥ minimums, ≤ 1, and x+w ≤ 1 / y+h ≤ 1 (the service refuses anything
 * outside). Snapping runs in integer hundredths so the clamp arithmetic is
 * exact; the sums stay ≤ 1 in float too (asserted exhaustively in the test).
 */
export function snap(r: RectFrac): RectFrac {
  const grid = (v: number) => Math.round(v * 100);
  const wi = Math.min(Math.max(grid(r.w), MIN_W * 100), 100);
  const hi = Math.min(Math.max(grid(r.h), MIN_H * 100), 100);
  const xi = Math.min(Math.max(grid(r.x), 0), 100 - wi);
  const yi = Math.min(Math.max(grid(r.y), 0), 100 - hi);
  return { x: xi / 100, y: yi / 100, w: wi / 100, h: hi / 100 };
}
