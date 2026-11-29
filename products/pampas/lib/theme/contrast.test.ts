import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CONTRAST_PAIRS, TOKENS } from "./tokens";

const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => { const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x); return (l1 + 0.05) / (l2 + 0.05); };

describe("token contrast", () => {
  for (const scheme of ["light", "v9"] as const)
    for (const [text, ground, min] of CONTRAST_PAIRS)
      it(scheme + ": " + text + " on " + ground + " >= " + min, () => {
        expect(ratio(TOKENS[scheme][text], TOKENS[scheme][ground])).toBeGreaterThanOrEqual(min);
      });
  // The palette is the chassis' now, so drift can only mean one thing: an
  // alias that stopped pointing at it. A hand-typed hex here would render a
  // colour these pairs never measured — which is exactly how the ground came
  // to be #faf7f0 while the brand ruled #FAF8F5.
  it("every palette alias reads from the chassis, none is hand-typed", () => {
    const css = readFileSync(new URL("../../app/globals.css", import.meta.url), "utf8");
    const root = css.slice(css.indexOf(":root {"), css.indexOf("@theme inline"));
    for (const alias of ["bg", "card", "fg", "muted", "border", "accent", "accent-ink",
      "accent-fill", "accent-fg", "accent-soft", "danger", "danger-fill", "danger-fg", "ring"])
      expect(root, `--${alias} is not read from the chassis`)
        .toMatch(new RegExp(`--${alias}:\\s*var\\(--fx-`));
    // The chart ramps stay literal on purpose — they are Pampas' own data
    // palette, not a suite role — so only the palette block above is gated.
    const palette = root.slice(0, root.indexOf("/* Categorical"));
    expect(palette.match(/#[0-9a-f]{3,6}/gi) ?? [], "palette alias with a literal hex").toEqual([]);
  });
});
