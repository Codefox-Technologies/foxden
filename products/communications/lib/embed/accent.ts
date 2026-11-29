import { contrastRatio } from "@/packages/brand/src/contrast.mjs";

// Culpeo's accent from packages/brand/tokens/products.json; an operator's accent replaces it per inbox.
export const DEFAULT_ACCENT = "#8F6295";
export const CONTRAST_FLOOR = 4.5;
export const INK_LIGHT = "#FFFFFF";
export const INK_DARK = "#1A1A1A";

export function isHexColour(value: string): boolean {
  return /^#[0-9A-Fa-f]{6}$/.test(value);
}

/** What a person typed for an accent, with the `#` added when they left it off ("0a7d4f" is #0A7D4F). */
export function typedAccent(value: string): string {
  const v = value.trim();
  return /^[0-9A-Fa-f]{6}$/.test(v) ? `#${v}` : v;
}

// WCAG 2 contrast ratio between two six-digit hex colours: the suite's one copy.
export { contrastRatio };

// The text colour on the accent: whichever ink reads better. Never a third colour.
export function inkFor(accent: string): string {
  return contrastRatio(accent, INK_LIGHT) >= contrastRatio(accent, INK_DARK) ? INK_LIGHT : INK_DARK;
}
