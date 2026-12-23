/**
 * No I/O: the settings form imports it too, so what an admin is told is what the server enforces.
 * The accent is both a button fill under white text and coloured text on the page. Both need 4.5:1, against
 * white and against the den ground (the stricter of the two). When the accent falls short, a darker fill
 * derived from it is used; one under 3:1 on the ground is refused, because darkened it would no longer be the
 * same hue.
 */

import { contrastRatio } from "@/packages/brand/src/contrast.mjs";

const WHITE = "#ffffff";
/** Must match `--fx-ground` in packages/brand/css/den.css. */
const GROUND = "#faf8f5";
/** WCAG AA for body text and for white-on-fill button labels. */
const TEXT_MIN = 4.5;
/** The floor for an accent we will darken rather than refuse. */
const GRAPHIC_MIN = 3;

export class InvalidAccentError extends Error {}

/** `#abc` or `#aabbcc` (any case, `#` optional) to lower-case `#rrggbb`, else null. */
export function normalizeHex(input: string): string | null {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(input.trim());
  if (!m) return null;
  let h = m[1]!.toLowerCase();
  if (h.length === 3) h = [...h].map((c) => c + c).join("");
  return `#${h}`;
}

function darken(hex: string, amount: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (c: number) =>
    Math.round(c * (1 - amount))
      .toString(16)
      .padStart(2, "0");
  return `#${f((n >> 16) & 255)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

interface AccentAssessment {
  accent: string;
  whiteOnAccent: number;
  accentOnGround: number;
  /** What buttons are filled with and links are drawn in. Equals `accent` when it passes alone. */
  fill: string;
  derived: boolean;
  whiteOnFill: number;
  fillOnGround: number;
}

/**
 * Throws `InvalidAccentError` for something that is not a hex colour, or is too light to darken (under 3:1 on
 * the ground).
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
