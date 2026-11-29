/**
 * WCAG 2.x contrast for the organisation accent (pure, no I/O: the settings
 * form imports it too, so what an admin is told is what the server enforces).
 *
 * An accent plays two roles on counterparty pages and in email: the fill of
 * a primary button under white text, and coloured text/links on the page.
 * Both are gated at 4.5:1 (AA body text), against pure white for the button
 * label and against the den ground (#faf8f5, slightly darker than white, so
 * the stricter of the two) for text on the page.
 *
 * The suite's own rule (`--brand-accent-fill`, see packages/brand) is the one
 * followed here: the accent itself stays a graphic colour, and a darker FILL
 * derived from it carries the text and buttons when the accent alone falls
 * short. A colour too pale to be recognisably the same hue once darkened
 * (under 3:1 on the ground) is refused rather than silently turned brown.
 */

import { contrastRatio, relativeLuminance } from "@/packages/brand/src/contrast.mjs";

export const WHITE = "#ffffff";
/** `--fx-ground` in packages/brand/css/den.css: the page the accent sits on. */
export const GROUND = "#faf8f5";
/** WCAG AA for body text and for white-on-fill button labels. */
export const TEXT_MIN = 4.5;
/** The floor for an accent we will darken rather than refuse. */
export const GRAPHIC_MIN = 3;

export class InvalidAccentError extends Error {}

/** `#abc` or `#aabbcc` (any case, `#` optional) to lower-case `#rrggbb`, else null. */
export function normalizeHex(input: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!m) return null;
  let h = m[1]!.toLowerCase();
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return `#${h}`;
}

/** WCAG relative luminance of a `#rrggbb`: the suite's one copy (`packages/brand/src/contrast.mjs`). */
export const luminance = relativeLuminance;

/** WCAG contrast ratio: the suite's one copy (`packages/brand/src/contrast.mjs`). */
export { contrastRatio };

/** Mix `hex` toward black by `amount` (0..1). */
function darken(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) =>
    Math.round(c * (1 - amount))
      .toString(16)
      .padStart(2, "0");
  return `#${f((n >> 16) & 255)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

export interface AccentAssessment {
  /** Normalised `#rrggbb` of what was entered. */
  accent: string;
  /** White text on the accent (the button label). */
  whiteOnAccent: number;
  /** The accent as text on the page ground. */
  accentOnGround: number;
  /** What buttons are filled with and links are drawn in. Equals `accent` when it passes alone. */
  fill: string;
  /** True when `fill` is a darker cut of `accent`. */
  derived: boolean;
  whiteOnFill: number;
  fillOnGround: number;
}

/**
 * Judge an accent. Throws `InvalidAccentError` for something that is not a
 * hex colour, or that is too light to darken into the same colour (under
 * 3:1 on the ground). Otherwise returns the accent and the fill to use.
 */
export function assessAccent(input: string): AccentAssessment {
  const accent = normalizeHex(input);
  if (!accent) throw new InvalidAccentError("Accent colour must be a hex colour such as #2f6b4f");
  const whiteOnAccent = contrastRatio(WHITE, accent);
  const accentOnGround = contrastRatio(accent, GROUND);
  const passes = (c: string) =>
    contrastRatio(WHITE, c) >= TEXT_MIN && contrastRatio(c, GROUND) >= TEXT_MIN;

  if (passes(accent)) {
    return {
      accent,
      whiteOnAccent,
      accentOnGround,
      fill: accent,
      derived: false,
      whiteOnFill: whiteOnAccent,
      fillOnGround: accentOnGround,
    };
  }
  if (accentOnGround < GRAPHIC_MIN) {
    throw new InvalidAccentError(
      `That colour is too light for white text and for text on the page (${accentOnGround.toFixed(2)}:1 on the page, ` +
        `${GRAPHIC_MIN}:1 is the least we can work with). Pick a darker one.`,
    );
  }
  let fill = accent;
  for (let step = 1; step <= 100 && !passes(fill); step++) fill = darken(accent, step / 100);
  return {
    accent,
    whiteOnAccent,
    accentOnGround,
    fill,
    derived: true,
    whiteOnFill: contrastRatio(WHITE, fill),
    fillOnGround: contrastRatio(fill, GROUND),
  };
}
