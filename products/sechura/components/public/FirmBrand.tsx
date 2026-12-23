import { accentCss } from "@/lib/portal/auth/brand";
import type { PublicBrand } from "@/lib/portal/auth/page";

/** The tokens come from a validated, clamped #RRGGBB, so the style block can carry nothing else. */
export function FirmAccent({ brand }: { brand: PublicBrand }) {
  const t = brand.accent;
  return t ? <style>{accentCss(t)}</style> : null;
}

export function FirmMark({ brand, height }: { brand: PublicBrand; height: number }) {
  return brand.logoUrl
    // eslint-disable-next-line @next/next/no-img-element
    ? <img className="sx-firm-logo" src={brand.logoUrl} alt={brand.firm} style={{ height, width: "auto" }} />
    : <span className="sx-firm-name">{brand.firm}</span>;
}
