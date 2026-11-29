import { describe, expect, it } from "vitest";
import { inkBBox } from "../src/signature/ink-trim.ts";

/** RGBA canvas data with ink (alpha 255) at the given [x, y] pixels. */
function rgba(width: number, height: number, ink: Array<[number, number]>): Uint8ClampedArray {
  const data = new Uint8ClampedArray(width * height * 4);
  for (const [x, y] of ink) data[(y * width + x) * 4 + 3] = 255;
  return data;
}

describe("inkBBox", () => {
  it("returns null for a blank image", () => {
    expect(inkBBox(rgba(10, 10, []), 10, 10)).toBeNull();
  });

  it("spans scattered ink — the draw-canvas margin case", () => {
    // A small squiggle in the middle of a wide canvas: the box hugs the
    // squiggle, not the canvas.
    const data = rgba(1000, 400, [
      [450, 180],
      [460, 195],
      [455, 210],
      [470, 185],
    ]);
    expect(inkBBox(data, 1000, 400)).toEqual({ left: 450, top: 180, right: 470, bottom: 210 });
  });

  it("ignores sub-threshold anti-aliasing fringe", () => {
    const data = rgba(10, 10, [[5, 5]]);
    data[(2 * 10 + 2) * 4 + 3] = 4; // faint fringe pixel below ALPHA_MIN
    expect(inkBBox(data, 10, 10)).toEqual({ left: 5, top: 5, right: 5, bottom: 5 });
  });
});
