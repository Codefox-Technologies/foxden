import type { CSSProperties } from "react";

/** Pure and client-safe: no I/O, so the ceremony UI can import it. */

/** The public, serialisable shape every surface renders from. */
export interface OrgBranding {
  /** Display name, or null (the product's own lockup is kept). */
  name: string | null;
  /** The logo: app-relative when it is Corsac's own (`/api/brand/logo?v=...`), absolute when it is the company's
   * from Codefox Admin. Or null. */
  logoUrl: string | null;
  /** The colour buttons are filled with and links are drawn in (contrast-safe), or null. */
  accentFill: string | null;
  supportEmail: string | null;
  footer: string | null;
}

/**
 * CSS custom properties that re-point the suite's accent roles on one
 * subtree. The chassis defines `--fx-accent-fill-hover` etc. at `:root` in
 * terms of `--brand-*`, which a descendant cannot re-point, so the `--fx-*`
 * roles themselves are overridden. White label text on the fill is already
 * the chassis rule (`--fx-accent-fill-ink`).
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

