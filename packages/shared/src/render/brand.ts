/**
 * Whose brand a printed page wears, decided once for the suite. Every product keeps its customers'
 * brand in its own table (Library `brands`, Fennec `brands`, Corsac's settings, Arctic's workspace
 * branding, Pulse's organisations, Pampas' themes) and this package holds no table; a product maps
 * its row onto `PrintBrand` and the renderer's page wears that.
 *
 * Three layers, nearest first, field by field:
 *
 *   1. **The organisation's own brand** (the customer's name, logo, accent, paper): always wins where set.
 *      A quote is the seller's document, a Library PDF is the organisation's.
 *   2. **The product's own look** (its species accent from `packages/brand`, its stylesheet): whatever
 *      the organisation has not set. The name falls back to the organisation's name, never the product's.
 *   3. **The Codefox house brand** (`tools/codefox-docs`): Codefox's own documents only. It never
 *      appears on a customer's page, not even as a fallback.
 *
 * Dependency-free on purpose (no Node import), so a worker, a route and a test can all take it.
 */
import type { Paper } from "./client.ts";

/** What a printed page needs from a brand, already resolved: no I/O left to do while printing. */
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
 * Layers 1 and 2: the organisation's fields over the product's defaults. An accent that is not
 * `#rrggbb` and a logo that is not PNG, JPEG or WebP are dropped rather than printed: SVG can carry
 * script and an accent is interpolated into CSS, so neither is trusted because a product stored it.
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
 * The organisation's accent over the product's, as CSS for a printed page: the rule under the head and
 * the callouts take it, links a darker cut of it. Empty when the organisation set none, so the product's
 * own `--brand-accent` (its `dist/product-<id>.css`) stands. An accent that is not `#rrggbb` writes nothing.
 */
export function printAccentCss(accent: string | null): string {
  if (!accent || !ACCENT.test(accent)) return "";
  return `:root { --brand-accent: ${accent}; --fx-accent: ${accent}; --fx-accent-ink: color-mix(in srgb, ${accent} 60%, var(--fx-ink)); }`;
}
