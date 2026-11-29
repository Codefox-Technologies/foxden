import { describe, expect, it } from "vitest";
import { fieldUserRect, type FracRect, type PageGeometry } from "@/lib/seal/transform";
import { clampRect, iou, userRectToFraction, viewportRectToFraction } from "./geometry";

/**
 * The contract: detection's user-space → fraction conversion is the exact
 * inverse of the sealer's fraction → user-space conversion. If these two
 * ever disagree, a detected field stamps somewhere other than where the
 * builder drew it — silently, and only on the sealed PDF.
 */

const ROTATIONS = [0, 90, 180, 270] as const;

/** A page with a non-zero CropBox origin, so x0/y0 offsets are exercised. */
function geoFor(rot: (typeof ROTATIONS)[number]): PageGeometry {
  const x0 = 12;
  const y0 = 24;
  const x1 = 12 + 595;
  const y1 = 24 + 842;
  const swap = rot === 90 || rot === 270;
  return { rot, x0, y0, x1, y1, vw: swap ? y1 - y0 : x1 - x0, vh: swap ? x1 - x0 : y1 - y0 };
}

const RECTS: FracRect[] = [
  { x: 0, y: 0, w: 1, h: 1 }, // whole page
  { x: 0.1, y: 0.2, w: 0.22, h: 0.06 }, // a signature box
  { x: 0.77, y: 0.9, w: 0.2, h: 0.04 }, // bottom-right
  { x: 0.5, y: 0.5, w: 0.03, h: 0.03 }, // a checkbox
];

describe("userRectToFraction", () => {
  for (const rot of ROTATIONS) {
    it(`inverts fieldUserRect at ${rot}°`, () => {
      const geo = geoFor(rot);
      for (const frac of RECTS) {
        const back = userRectToFraction(geo, fieldUserRect(geo, frac));
        expect(back.x).toBeCloseTo(frac.x, 9);
        expect(back.y).toBeCloseTo(frac.y, 9);
        expect(back.w).toBeCloseTo(frac.w, 9);
        expect(back.h).toBeCloseTo(frac.h, 9);
      }
    });
  }

  it("puts a top-left widget at the top-left on an unrotated page", () => {
    const geo = geoFor(0);
    // User space is bottom-left: a box at the TOP of the page has a high y.
    const frac = userRectToFraction(geo, { x: geo.x0, y: geo.y1 - 50, w: 100, h: 50 });
    expect(frac.x).toBe(0);
    expect(frac.y).toBe(0);
  });
});

describe("viewportRectToFraction", () => {
  it("divides through by the viewport", () => {
    expect(viewportRectToFraction(200, 400, { left: 50, top: 100, w: 20, h: 40 })).toEqual({
      x: 0.25,
      y: 0.25,
      w: 0.1,
      h: 0.1,
    });
  });
});

describe("clampRect", () => {
  it("passes an in-bounds rect through", () => {
    const r = { x: 0.1, y: 0.1, w: 0.2, h: 0.2 };
    expect(clampRect(r)).toEqual(r);
  });

  it("trims a rect that runs off the right edge", () => {
    expect(clampRect({ x: 0.9, y: 0, w: 0.5, h: 0.1 })).toEqual({ x: 0.9, y: 0, w: 0.1, h: 0.1 });
  });

  it("pulls a negative origin back to zero", () => {
    expect(clampRect({ x: -0.2, y: -0.1, w: 0.3, h: 0.3 })).toEqual({
      x: 0,
      y: 0,
      w: 0.3,
      h: 0.3,
    });
  });

  it("rejects a box with nothing left inside the page", () => {
    expect(clampRect({ x: 1, y: 0, w: 0.2, h: 0.2 })).toBeNull();
    expect(clampRect({ x: 0, y: 0, w: 0, h: 0.2 })).toBeNull();
    expect(clampRect({ x: NaN, y: 0, w: 0.2, h: 0.2 })).toBeNull();
  });
});

describe("iou", () => {
  it("is 0 for disjoint boxes and 1 for identical ones", () => {
    const a = { x: 0, y: 0, w: 0.1, h: 0.1 };
    expect(iou(a, { x: 0.5, y: 0.5, w: 0.1, h: 0.1 })).toBe(0);
    expect(iou(a, a)).toBe(1);
  });

  it("is small for boxes that merely touch at a corner", () => {
    const a = { x: 0, y: 0, w: 0.1, h: 0.1 };
    expect(iou(a, { x: 0.09, y: 0.09, w: 0.1, h: 0.1 })).toBeLessThan(0.01);
  });

  it("is large for a tag sitting inside the widget it describes", () => {
    const widget = { x: 0.1, y: 0.1, w: 0.2, h: 0.06 };
    const tag = { x: 0.11, y: 0.11, w: 0.18, h: 0.05 };
    expect(iou(widget, tag)).toBeGreaterThan(0.2);
  });
});
