import type { PDFPage } from "@cantoo/pdf-lib";

/**
 * The builder places fields as fractions of the ROTATED pdfjs viewport (top-left origin). This inverts that
 * per rotation R over CropBox [x0,y0,x1,y1] (else MediaBox):
 * R=0: user (x0+vx, y1-vy), viewport (x1-x0) x (y1-y0)
 * R=90: user (x0+vy, y0+vx), viewport (y1-y0) x (x1-x0)
 * R=180: user (x1-vx, y0+vy), viewport (x1-x0) x (y1-y0)
 * R=270: user (x1-vy, y1-vx), viewport (y1-y0) x (x1-x0)
 */

export type PageGeometry = {
  rot: 0 | 90 | 180 | 270;
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  vw: number;
  vh: number;
};

/** Fractions, top-left origin: the stored shape. */
export type FracRect = { x: number; y: number; w: number; h: number };

export function pageGeometry(page: PDFPage): PageGeometry {
  const angle = ((page.getRotation().angle % 360) + 360) % 360;
  if (angle !== 0 && angle !== 90 && angle !== 180 && angle !== 270) {
    throw new Error(`unsupported page rotation: ${angle}`); // ingest cannot produce this; loud beats wrong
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

function viewportRect(geo: PageGeometry, f: FracRect) {
  return { left: f.x * geo.vw, top: f.y * geo.vh, w: f.w * geo.vw, h: f.h * geo.vh };
}

/** pdf-lib rotates about the image's anchor. width and height stay the viewport's; rotate = R degrees. */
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

/** Viewport units. */
export const TEXT_PAD = 2;
/** Approximate cap height, to center the baseline. */
const CAP_RATIO = 0.7;

/** pdf-lib rotates about the baseline origin; rotate = R degrees. */
export function textAnchor(
  geo: PageGeometry,
  f: FracRect,
  fontSize: number,
): { x: number; y: number; rotate: number } {
  const { left, top, h } = viewportRect(geo, f);
  const point = viewportPointToUser(geo, left + TEXT_PAD, top + (h + CAP_RATIO * fontSize) / 2);
  return { ...point, rotate: geo.rot };
}
