import type { CSSProperties } from "react";

/** No I/O: the ceremony UI imports it. */

export interface OrgBranding {
  /** Display name, or null (the product's own lockup is kept). */
  name: string | null;
  /** App-relative when it is Corsac's own, absolute when it is the company's from Admin. */
  logoUrl: string | null;
  /** Contrast-safe. */
  accentFill: string | null;
  supportEmail: string | null;
  footer: string | null;
}

/**
 * The chassis defines `--fx-accent-fill-hover` and the others at `:root` from `--brand-*`, which a descendant
 * cannot re-point, so the `--fx-*` roles themselves are overridden.
 */
export function brandStyle(b: OrgBranding | null | undefined): CSSProperties | undefined {
  if (!b?.accentFill) return undefined;
  return {
    "--fx-accent-fill": b.accentFill,
    "--fx-accent-fill-hover": `color-mix(in srgb, ${b.accentFill} 85%, var(--fx-ink))`,
    "--fx-accent-ink": b.accentFill,
    "--fx-focus": b.accentFill,
  } as CSSProperties;
}

