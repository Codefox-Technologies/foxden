import type { ReactNode } from "react";
import { notFound } from "next/navigation";
import { accentCss, accentTokens } from "@/lib/portal/auth/brand";
import { currentPortalBrand, type PortalBrand } from "@/lib/portal/auth/page";
import { ByCodefox } from "@/components/brand/Logo";

export type { PortalBrand };

export async function portalPage(): Promise<PortalBrand> {
  const brand = await currentPortalBrand();
  if (!brand) notFound();
  return brand;
}

/**
 * The firm's brand, never the product's. The accent tokens come from a validated #RRGGBB, so the style block
 * can carry nothing else.
 */
export function PortalScreen({ brand, title, children }: { brand: PortalBrand; title: string; children: ReactNode }) {
  const t = brand.look.accent ? accentTokens(brand.look.accent) : null;
  return (
    <main className="fx-screen sx-portal">
      {t && <style>{accentCss(t)}</style>}
      <section className="fx-card fx-screen-card wl-auth">
        <div className="fx-screen-brand">
          {brand.look.logoUrl
            // eslint-disable-next-line @next/next/no-img-element
            ? <img src={brand.look.logoUrl} alt={brand.firm} style={{ maxHeight: 48, maxWidth: 220 }} />
            : <span className="fx-screen-title" style={{ margin: 0 }}>{brand.firm}</span>}
        </div>
        <h1 className="fx-screen-title">{title}</h1>
        {children}
        <p className="sx-byline-foot"><ByCodefox /></p>
      </section>
    </main>
  );
}
