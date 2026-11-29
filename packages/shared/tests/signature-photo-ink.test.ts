import { describe, expect, it } from "vitest";
import { inkifyPixels } from "../src/signature/photo-ink.ts";

/** RGBA buffer painted a flat luminance, with a painter for the ink. */
function field(w: number, h: number, paper: number): Uint8ClampedArray {
  const d = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    d[i * 4] = paper;
    d[i * 4 + 1] = paper;
    d[i * 4 + 2] = paper;
    d[i * 4 + 3] = 255;
  }
  return d;
}

function stroke(d: Uint8ClampedArray, w: number, y0: number, y1: number, x0: number, x1: number, v: number) {
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const p = (y * w + x) * 4;
      d[p] = v;
      d[p + 1] = v;
      d[p + 2] = v;
      d[p + 3] = 255;
    }
  }
}

const W = 100;
const H = 100;

describe("inkifyPixels", () => {
  it("lifts a dark stroke off white paper and recolours it to house ink", () => {
    const d = field(W, H, 250);
    stroke(d, W, 40, 60, 20, 80, 20);
    const r = inkifyPixels(d, W, H);
    expect(r.ok).toBe(true);
    // Every surviving ink pixel is #0A0908, whatever colour it started.
    const p = (50 * W + 50) * 4;
    expect([d[p], d[p + 1], d[p + 2]]).toEqual([0x0a, 0x09, 0x08]);
    expect(d[p + 3]).toBeGreaterThanOrEqual(200);
    // Paper is fully transparent.
    expect(d[(5 * W + 5) * 4 + 3]).toBe(0);
  });

  it("refuses a blank page — there is nothing to separate", () => {
    const r = inkifyPixels(field(W, H, 250), W, H);
    expect(r).toEqual({ ok: false, reason: "no-ink" });
  });

  it("thresholds against the paper it measured, not a fixed constant", () => {
    // Grey paper under bad light with darker ink still separates.
    const d = field(W, H, 170);
    stroke(d, W, 40, 60, 20, 80, 40);
    expect(inkifyPixels(d, W, H).ok).toBe(true);
  });

  it("lifts a thin signature that covers well under 5% of the photo", () => {
    // 600 ink pixels on 80,000: a pen line across a phone photo of a page.
    const w = 400;
    const d = field(w, 200, 245);
    stroke(d, w, 99, 101, 50, 350, 25);
    expect(inkifyPixels(d, w, 200).ok).toBe(true);
    expect(d[(100 * w + 200) * 4 + 3]).toBeGreaterThanOrEqual(200);
  });

  it("refuses a frame that is mostly ink — shot in shadow, or dark mode", () => {
    const d = field(W, H, 250);
    stroke(d, W, 5, 95, 5, 95, 10); // ~81% of the frame
    expect(inkifyPixels(d, W, H)).toEqual({ ok: false, reason: "too-dark" });
  });
});

