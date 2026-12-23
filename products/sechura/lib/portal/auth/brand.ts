import { overCompanyBrand, type WorkspaceBrand } from "@codefox/shared/contracts/workspace-profile.ts";
import { contrastRatio, hexToOklch, oklchToHex } from "@/lib/ui/colour-math";

/**
 * Pure. The den register is the band every suite accent sits in: OKLCH lightness 0.55 to 0.66, chroma at
 * most 0.093. A firm's colour is clamped into it, keeping its hue. The fill is stepped darker until white
 * passes AA (4.5:1), as packages/brand's `--brand-accent-fill` does.
 */
export const DEN_REGISTER = { minL: 0.55, maxL: 0.66, maxC: 0.093 } as const;
/** Must match packages/brand/tokens/core.json (den.groundLight, the ink canvas). */
const PAPER = "#FAF8F5";
const INK = "#15130E";
const HEX = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i;

/** `#RGB` or `#RRGGBB` (the `#` optional) as `#RRGGBB`, or null. */
export function parseHex(raw: string): string | null {
  const m = HEX.exec(raw.trim());
  if (!m) return null;
  const h = m[1]!.length === 3 ? [...m[1]!].map((c) => c + c).join("") : m[1]!;
  return `#${h.toUpperCase()}`;
}

/** Keeps the hue. */
export function clampAccent(hex: string): string {
  const { L, C, h } = hexToOklch(hex);
  const l = Math.min(DEN_REGISTER.maxL, Math.max(DEN_REGISTER.minL, L));
  const c = Math.min(DEN_REGISTER.maxC, C);
  return oklchToHex(l, c, h);
}

/** den.css reads these. */
export function accentTokens(accent: string): { accent: string; fill: string; ink: string; dark: string } {
  const { L, C, h } = hexToOklch(accent);
  /** Until `on` passes 4.5:1 against it. */
  const darkenFor = (on: string) => {
    let l = L;
    let c = accent;
    while (contrastRatio(on, c) < 4.5 && l > 0.3) {
      l -= 0.005;
      c = oklchToHex(l, C, h);
    }
    return c;
  };
  const fill = darkenFor("#FFFFFF");   // White text on a primary button
  const ink = darkenFor(PAPER);        // The accent as text on the den ground
  // The same hue lifted until it reads as a graphic on the ink ground.
  let d = Math.max(L, 0.72);
  let dark = oklchToHex(d, C, h);
  while (contrastRatio(dark, INK) < 3 && d < 0.95) {
    d += 0.01;
    dark = oklchToHex(d, C, h);
  }
  return { accent, fill, ink, dark };
}

/**
 * In light every accent role reads `--brand-v9-*`, which the product's own file sets at
 * `:root[data-product]`: set there too, later, or the firm's colour never shows.
 */
export function accentCss(t: ReturnType<typeof accentTokens>): string {
  const mix = (pct: number, base: string) => `color-mix(in srgb, ${t.accent} ${pct}%, var(--brand-v9-${base}))`;
  return `:root,:root[data-product]{--brand-accent:${t.accent};--brand-accent-ink:${t.ink};--brand-accent-fill:${t.fill};--brand-accent-dark:${t.dark};`
    + `--brand-v9-accent:${t.accent};--brand-v9-fill:${t.fill};--brand-v9-accent-ink:${t.ink};`
    + `--brand-v9-accent-soft:${mix(8, "paper")};--brand-v9-accent-soft-2:${mix(14, "paper")};--brand-v9-accent-line:${mix(55, "paper")};`
    + `--brand-v9-accent-deep:${mix(55, "ink")};--brand-v9-wash:${mix(4, "paper")};--brand-v9-panel:${mix(8, "paper")}}`;
}

/**
 * The portal's own accent and logo where set, else the company's from Admin, else none. What the workspace
 * stored is untouched: that is what its settings page edits.
 */
export interface PortalLook { accent: string | null; logoUrl: string | null }
export function portalLook(own: { accent: string | null; logo: { sha256: string } | null }, company: WorkspaceBrand | null): PortalLook {
  const { accent, logoUrl } = overCompanyBrand({ accent: own.accent, logoUrl: own.logo ? `/portal/login/logo?h=${own.logo.sha256}` : null }, company);
  const hex = !own.accent && accent ? parseHex(accent) : null;
  return { accent: own.accent || (hex ? clampAccent(hex) : null), logoUrl };
}

/** Recognised by their bytes: never SVG, never the client's claim. */
export function sniffImage(bytes: Uint8Array): "image/png" | "image/jpeg" | "image/webp" | null {
  const b = bytes;
  if (b.length > 8 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47 && b[4] === 0x0d && b[5] === 0x0a && b[6] === 0x1a && b[7] === 0x0a) return "image/png";
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.length > 12 && String.fromCharCode(...b.slice(0, 4)) === "RIFF" && String.fromCharCode(...b.slice(8, 12)) === "WEBP") return "image/webp";
  return null;
}

export const MAX_LOGO_BYTES = 512 * 1024;
