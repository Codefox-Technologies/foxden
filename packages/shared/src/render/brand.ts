/**
 * Whose brand a printed page wears, field by field: the organisation's own always wins where set; then the
 * product's look, with the name falling back to the organisation's, never the product's. The Codefox house brand
 * never appears on a customer's page, not even as a fallback.
 * Dependency-free (no Node import).
 */
import type { Paper } from "./client.ts";

/** Already resolved: no I/O left to do while printing. */
export interface PrintBrand {
  /** The name the page names: the organisation's brand name, else the organisation's own. */
  name: string;
  /** `#rrggbb`, or null for the product's own accent. */
  accent: string | null;
  /** A `data:` URL, or null. The renderer fetches nothing, so a logo is always written in. */
  logo: string | null;
  paper: Paper;
}

/** The organisation's fields as a product stored them; null or blank is "not set". */
export interface OrgBrandFields {
  brandName?: string | null;
  organisationName: string;
  accent?: string | null;
  logo?: { bytes: Uint8Array; type: string } | null;
  paper?: Paper | null;
}

const ACCENT = /^#[0-9a-f]{6}$/i;
const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

/**
 * The organisation's fields over the product's defaults. An accent that is not `#rrggbb` and a logo that is not
 * PNG, JPEG or WebP are dropped: SVG can carry script and an accent goes into CSS, so neither is trusted because a
 * product stored it.
 */
export function resolvePrintBrand(org: OrgBrandFields, product: { paper?: Paper } = {}): PrintBrand {
  const accent = org.accent?.trim() ?? "";
  const logo = org.logo && LOGO_TYPES.has(org.logo.type) ? logoDataUrl(org.logo.bytes, org.logo.type) : null;
  return {
    name: org.brandName?.replace(/\s+/g, " ").trim() || org.organisationName,
    accent: ACCENT.test(accent) ? accent.toLowerCase() : null,
    logo,
    paper: org.paper ?? product.paper ?? "A4",
  };
}

/** Bytes as the `data:` URL a printed page carries. */
export function logoDataUrl(bytes: Uint8Array, type: string): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `data:${type};base64,${btoa(binary)}`;
}

/**
 * The organisation's accent over the product's. Empty when none is set, or it is not `#rrggbb`, so the product's
 * own `--brand-accent` stands.
 */
export function printAccentCss(accent: string | null): string {
  if (!accent || !ACCENT.test(accent)) return "";
  return `:root { --brand-accent: ${accent}; --fx-accent: ${accent}; --fx-accent-ink: color-mix(in srgb, ${accent} 60%, var(--fx-ink)); }`;
}
