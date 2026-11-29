import type { PDFPage } from "@cantoo/pdf-lib";

/**
 * Rotation- and CropBox-aware coordinate transform between the builder's
 * pdfjs viewport space and PDF user space (spec §12.1).
 *
 * The builder placed fields as fractions of the ROTATED pdfjs viewport
 * (top-left origin, `page.getViewport({ scale: 1 })`). This module inverts
 * that math: a viewport point (vx, vy) maps to user space per rotation R
 * over CropBox [x0,y0,x1,y1] (falling back to MediaBox):
 *
 *   R    user x     user y     vw       vh
 *   0    x0+vx      y1-vy      x1-x0    y1-y0
 *   90   x0+vy      y0+vx      y1-y0    x1-x0
 *   180  x1-vx      y0+vy      x1-x0    y1-y0
 *   270  x1-vy      y1-vx      y1-y0    x1-x0
 *
 * Pure math — no pdf-lib imports beyond types.
 */

export type PageGeometry = {
  rot: 0 | 90 | 180 | 270;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** ROTATED viewport dims — the pdfjs contract the builder placed against. */
  vw: number;
  vh: number;
};

/** Fractional field rect (top-left origin) — the persisted x/y/w/h shape. */
export type FracRect = { x: number; y: number; w: number; h: number };

export function pageGeometry(page: PDFPage): PageGeometry {
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  if (angle !== 0 && angle !== 90 && angle !== 180 && angle !== 270) {
    throw new Error(`unsupported page rotation: ${angle}`); // ingest can't produce this; loud beats wrong
  }
  const rot = angle as PageGeometry["rot"];
  const box = page.getCropBox(); // pdf-lib falls back to the MediaBox
  const x0 = box.x;
  const y0 = box.y;
  const x1 = box.x + box.width;
  const y1 = box.y + box.height;
  const swap = rot === 90 || rot === 270;
  return {
    rot,
    x0,
    y0,
    x1,
    y1,
    vw: swap ? y1 - y0 : x1 - x0,
    vh: swap ? x1 - x0 : y1 - y0,
  };
}

/** Viewport point (top-left origin) → user-space point, per the table above. */
export function viewportPointToUser(
  geo: PageGeometry,
  vx: number,
  vy: number,
): { x: number; y: number } {
  switch (geo.rot) {
    case 0:
      return { x: geo.x0 + vx, y: geo.y1 - vy };
    case 90:
      return { x: geo.x0 + vy, y: geo.y0 + vx };
    case 180:
      return { x: geo.x1 - vx, y: geo.y0 + vy };
    case 270:
      return { x: geo.x1 - vy, y: geo.y1 - vx };
  }
}

/** Field rect in viewport units: left/top/w/h = fractions × viewport dims. */
function viewportRect(geo: PageGeometry, f: FracRect) {
  return { left: f.x * geo.vw, top: f.y * geo.vh, w: f.w * geo.vw, h: f.h * geo.vh };
}

/** Axis-aligned user-space box covering the field. */
export function fieldUserRect(
  geo: PageGeometry,
  f: FracRect,
): { x: number; y: number; w: number; h: number } {
  const { left, top, w, h } = viewportRect(geo, f);
  switch (geo.rot) {
    case 0:
      return { x: geo.x0 + left, y: geo.y1 - top - h, w, h };
    case 90:
      return { x: geo.x0 + top, y: geo.y0 + left, w: h, h: w };
    case 180:
      return { x: geo.x1 - left - w, y: geo.y0 + top, w, h };
    case 270:
      return { x: geo.x1 - top - h, y: geo.y1 - left - w, w: h, h: w };
  }
}

/**
 * Where the image's local origin lands under pdf-lib's rotate-about-anchor
 * drawing. width/height stay the VIEWPORT w/h; rotate = R degrees.
 */
export function imageAnchor(
  geo: PageGeometry,
  f: FracRect,
): { x: number; y: number; width: number; height: number; rotate: number } {
  const { left, top, w, h } = viewportRect(geo, f);
  const rotate = geo.rot;
  switch (geo.rot) {
    case 0:
      return { x: geo.x0 + left, y: geo.y1 - top - h, width: w, height: h, rotate };
    case 90:
      return { x: geo.x0 + top + h, y: geo.y0 + left, width: w, height: h, rotate };
    case 180:
      return { x: geo.x1 - left, y: geo.y0 + top + h, width: w, height: h, rotate };
    case 270:
      return { x: geo.x1 - top - h, y: geo.y1 - left, width: w, height: h, rotate };
  }
}

/** Left inset of a text baseline inside its field rect, viewport units. */
export const TEXT_PAD = 2;
/** Approximate cap-height ratio used to center the baseline vertically. */
const CAP_RATIO = 0.7;

/**
 * Baseline start for `drawText` (rotate-about-baseline-origin): viewport
 * point (left + TEXT_PAD, top + (rectH + CAP_RATIO·fontSize)/2), mapped to
 * user space; rotate = R degrees.
 */
export function textAnchor(
  geo: PageGeometry,
  f: FracRect,
  fontSize: number,
): { x: number; y: number; rotate: number } {
  const { left, top, h } = viewportRect(geo, f);
  const point = viewportPointToUser(geo, left + TEXT_PAD, top + (h + CAP_RATIO * fontSize) / 2);
  return { ...point, rotate: geo.rot };
}
