import { contrastRatio } from "@brand/src/contrast.mjs";
import products from "@brand/tokens/products.json";

/**
 * The client's brand colour is used only where it has WCAG AA text contrast (4.5:1) against every light
 * surface the portal draws, which also holds for white text on a button filled with it. It is the primary
 * of the brand kit of the company behind the instance's mail domain. The dark theme keeps Fennec's accent:
 * gate it against the dark surfaces before using it there.
 */
const AA_TEXT = 4.5;

type Fennec = { id: string; theme: { light: { surface: string; ground: string; surface2: string } } };
const { light } = (products as unknown as Fennec[]).find((p) => p.id === "fennec")!.theme;
const PORTAL_SURFACES: readonly string[] = [light.surface, light.ground, light.surface2];

/** "#abc" or "#aabbcc", any case, as "#aabbcc"; anything else is null. */
function hexOf(colour: string | null | undefined): string | null {
  const m = colour?.trim().toLowerCase().match(/^#([0-9a-f]{3}|[0-9a-f]{6})$/);
  if (!m) return null;
  const digits = m[1]!.length === 3 ? [...m[1]!].map((d) => d + d).join("") : m[1]!;
  return `#${digits}`;
}

/** The lowest of its contrasts on the portal's surfaces, or null for no colour. */
function portalContrast(colour: string | null | undefined): number | null {
  const hex = hexOf(colour);
  return hex ? Math.min(...PORTAL_SURFACES.map((surface) => contrastRatio(hex, surface) as number)) : null;
}

/** null keeps Fennec's accent. */
export function portalAccent(colour: string | null | undefined): string | null {
  const ratio = portalContrast(colour);
  return ratio !== null && ratio >= AA_TEXT ? hexOf(colour) : null;
}

/** What the staff screen and `list_brands` say. */
export async function portalColour(brand: { fromEmail: string | null } | undefined): Promise<{ colour: string | null; used: boolean }> {
  const domain = brand?.fromEmail?.split("@")[1];
  // Lazy, so the measuring above stays importable without a database.
  const { primaryForDomain } = await import("@/modules/brand-kit/service");
  const colour = domain ? hexOf(await primaryForDomain(domain)) : null;
  return { colour, used: portalAccent(colour) !== null };
}

/**
 * The accent's old and v9 tokens alike. Fennec's own file sets `--brand-v9-*` at `:root[data-product]`, so
 * the portal sets them at the same specificity, later. The washes, edge and deep are mixed with v9's own
 * paper and ink, so no hex is typed.
 */
export function portalAccentCss(accent: string): string {
  const mix = (pct: number, base: string) => `color-mix(in srgb, ${accent} ${pct}%, var(${base}))`;
  return `:root,:root[data-product]{--brand-accent:${accent};--brand-accent-ink:${accent};--brand-accent-fill:${accent};`
    + `--brand-v9-accent:${accent};--brand-v9-fill:${accent};--brand-v9-accent-ink:${accent};`
    + `--brand-v9-accent-soft:${mix(6, "--brand-v9-paper")};--brand-v9-accent-soft-2:${mix(12, "--brand-v9-paper")};`
    + `--brand-v9-accent-line:${mix(55, "--brand-v9-paper")};--brand-v9-accent-deep:${mix(55, "--brand-v9-ink")};`
    + `--brand-v9-wash:${mix(4, "--brand-v9-paper")};--brand-v9-panel:${mix(8, "--brand-v9-paper")}}`;
}
