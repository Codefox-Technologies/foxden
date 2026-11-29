import { describe, expect, it } from "vitest";
import { THEME_PRESETS } from "../src/index";

// WCAG relative luminance + contrast ratio — ported from lib/theme/contrast.test.ts.
const lum = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a: string, b: string) => {
  const [l1, l2] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (l1 + 0.05) / (l2 + 0.05);
};

// What a hosted page falls back to for keys a theme/preset omits (the den palette
// the hosted layouts hardcode today). Presets are judged on these effective values.
const DEN_FALLBACK = { background: "#FAF8F5", text: "#221F1A", accent: "#A4604E", onAccent: "#FFFFFF" };

describe("THEME_PRESETS", () => {
  it("contrast is the audit-grade preset: AAA body text and a 3:1 border on its ground", () => {
    const contrast = THEME_PRESETS.find((p) => p.id === "contrast")!.theme;
    expect(ratio(contrast.text!, contrast.background!)).toBeGreaterThanOrEqual(7);
    expect(ratio(contrast.border!, contrast.background!)).toBeGreaterThanOrEqual(3);
  });
  it("every preset passes WCAG contrast: text/bg >= 4.5:1, accent/bg >= 3:1, on-accent/accent >= 4.5:1", () => {
    for (const preset of THEME_PRESETS) {
      const t = { ...DEN_FALLBACK, ...preset.theme };
      expect(ratio(t.text, t.background), `${preset.id}: text on bg`).toBeGreaterThanOrEqual(4.5);
      expect(ratio(t.accent, t.background), `${preset.id}: accent on bg`).toBeGreaterThanOrEqual(3);
      expect(ratio(t.onAccent, t.accent), `${preset.id}: on-accent on accent`).toBeGreaterThanOrEqual(4.5);
    }
  });
});

