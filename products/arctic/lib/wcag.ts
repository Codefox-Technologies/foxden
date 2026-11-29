/**
 * WCAG 2.x contrast maths, in one place.
 *
 * Extracted so the speaker palette and the focus ring measure themselves with
 * the same implementation rather than two copies that can drift apart. The
 * maths itself is the suite's one copy, packages/brand/src/contrast.mjs; this
 * module adds the strict hex check and the compositing. Pure and
 * isomorphic — no filesystem, no DOM. The CSS-reading side lives in
 * lib/test-support/design-tokens.ts.
 */
import { contrastRatio as brandContrast, relativeLuminance as brandLuminance } from "@brand/src/contrast.mjs";

function channels(hex: string): [number, number, number] {
  const parsed = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!parsed) throw new Error(`expected a 6-digit hex colour, got ${JSON.stringify(hex)}`);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(parsed[1].slice(i, i + 2), 16));
  return [r, g, b];
}

/** WCAG relative luminance of a 6-digit sRGB hex: the suite's one copy, after this module's check of the hex. */
export function relativeLuminance(hex: string): number {
  channels(hex);
  return brandLuminance(hex.trim());
}

/** WCAG contrast ratio between two 6-digit sRGB hexes. Symmetric, 1..21. */
export function contrastRatio(a: string, b: string): number {
  channels(a);
  channels(b);
  return brandContrast(a.trim(), b.trim());
}

/**
 * Flatten `foreground` at `alpha` over an opaque `background`, the way a
 * browser composites a `ring-<colour>/NN` utility.
 *
 * This is what makes a translucent ring measurable at all: the ratio that
 * matters is not the token's own contrast but the contrast of the *composited*
 * pixel against the very surface it was blended with.
 */
export function compositeOver(foreground: string, alpha: number, background: string): string {
  if (!(alpha >= 0 && alpha <= 1)) throw new Error(`alpha must be within 0..1, got ${alpha}`);
  const fg = channels(foreground);
  const bg = channels(background);
  const mixed = fg.map((c, i) => Math.round(alpha * c + (1 - alpha) * bg[i]));
  return `#${mixed.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** WCAG 1.4.11: non-text UI components and states need 3:1 against neighbours. */
export const NON_TEXT_CONTRAST_FLOOR = 3;

/** WCAG 1.4.3 AA for body-sized text. */
export const TEXT_CONTRAST_FLOOR = 4.5;
