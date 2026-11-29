import { describe, it, expect } from "vitest";
import { compositeOver, contrastRatio, relativeLuminance } from "./wcag";

/*
 * Self-checks for the contrast maths itself. Every palette test in this repo
 * leans on these two functions, so they are pinned against published reference
 * values — otherwise a subtly wrong gamma curve would let the whole design
 * system "pass" while measuring nothing.
 */

describe("contrastRatio", () => {
  it("computes the canonical black/white ratio", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
  });

  it("computes 1:1 for identical colours", () => {
    expect(contrastRatio("#83580c", "#83580c")).toBeCloseTo(1, 10);
  });

  it("is symmetric", () => {
    expect(contrastRatio("#83580c", "#faf8f5")).toBeCloseTo(
      contrastRatio("#faf8f5", "#83580c"),
      10,
    );
  });

  it("agrees with a published reference pair (#767676 on white is 4.54:1)", () => {
    expect(contrastRatio("#767676", "#ffffff")).toBeCloseTo(4.54, 2);
  });

  it("agrees with a second reference pair (#595959 on white is 7.0:1)", () => {
    expect(contrastRatio("#595959", "#ffffff")).toBeCloseTo(7.0, 1);
  });

  it("rejects anything that is not a 6-digit hex, rather than measuring garbage", () => {
    expect(() => contrastRatio("#fff", "#ffffff")).toThrow(/6-digit hex/);
    expect(() => contrastRatio("rebeccapurple", "#ffffff")).toThrow(/6-digit hex/);
    expect(() => contrastRatio("#ffffff80", "#ffffff")).toThrow(/6-digit hex/);
  });
});

describe("relativeLuminance", () => {
  it("bounds black and white at 0 and 1", () => {
    expect(relativeLuminance("#000000")).toBeCloseTo(0, 10);
    expect(relativeLuminance("#ffffff")).toBeCloseTo(1, 10);
  });

  it("applies the sRGB gamma curve, not a naive average", () => {
    // Mid-grey is ~21.6% luminance, not 50%. A linear implementation gets 0.5.
    expect(relativeLuminance("#808080")).toBeCloseTo(0.2159, 3);
  });

  it("weights green above red above blue", () => {
    const [r, g, b] = ["#ff0000", "#00ff00", "#0000ff"].map(relativeLuminance);
    expect(g).toBeGreaterThan(r);
    expect(r).toBeGreaterThan(b);
  });
});

describe("compositeOver — what the browser does to `ring-<colour>/NN`", () => {
  it("is a no-op at full opacity", () => {
    expect(compositeOver("#3e7a99", 1, "#f0ede8")).toBe("#3e7a99");
  });

  it("returns the background at zero opacity", () => {
    expect(compositeOver("#3e7a99", 0, "#f0ede8")).toBe("#f0ede8");
  });

  it("lands halfway at 50%", () => {
    expect(compositeOver("#000000", 0.5, "#ffffff")).toBe("#808080");
  });

  it("collapses contrast as opacity drops — the reason translucent rings fail", () => {
    // The live focus-ring token on --surface-2: 4.04:1 solid, 2.17:1 at 60%.
    const ring = "#3e7a99";
    const surface = "#f0ede8";
    const solid = contrastRatio(ring, surface);
    const faded = contrastRatio(compositeOver(ring, 0.6, surface), surface);
    expect(solid).toBeGreaterThan(3);
    expect(faded).toBeLessThan(solid);
    // A ring the reviewer can see in a screenshot, that a keyboard user cannot.
    expect(faded).toBeLessThan(3);
  });

  it("rejects an out-of-range alpha instead of silently clamping", () => {
    expect(() => compositeOver("#000000", 1.5, "#ffffff")).toThrow(/0\.\.1/);
    expect(() => compositeOver("#000000", -0.2, "#ffffff")).toThrow(/0\.\.1/);
  });
});
