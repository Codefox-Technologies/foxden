import type { Metadata } from "next";
import type { ReaderCompany } from "@/lib/campaigns/reader";
import { CONTENT_GREEN } from "@/lib/design/palette";
import { DEN_GROUND, DEN_INK } from "@/packages/brand/react/suite-head";

/**
 * What a customer's page unfurls into when its link is shared: the company's own name and colour, never Growth's. The
 * root's card is Growth's, so every customer page sets this.
 */

export const COMPANY_CARD = "/api/public/company-card";
export const COMPANY_CARD_SIZE = { width: 1200, height: 630 } as const;

export function customerMetadata(company: Pick<ReaderCompany, "name">, title: string, description?: string): Metadata {
  const images = [{ url: COMPANY_CARD, ...COMPANY_CARD_SIZE, alt: company.name }];
  return {
    title: { absolute: `${title}, ${company.name}` },
    applicationName: company.name,
    ...(description ? { description } : {}),
    openGraph: { type: "website", siteName: company.name, title, ...(description ? { description } : {}), images },
    twitter: { card: "summary_large_image", title, ...(description ? { description } : {}), images },
  };
}

export const cardAccent = (company: Pick<ReaderCompany, "accent">): string => (company.accent && /^#[0-9a-f]{6}$/i.test(company.accent) ? company.accent : CONTENT_GREEN.fill);

/**
 * The card, for `next/og`'s ImageResponse, which takes flexbox only: every box with more than one child says so. No
 * product's mark or byline.
 */
export function CompanyCard({ company }: { company: Pick<ReaderCompany, "name" | "accent"> }) {
  const accent = cardAccent(company);
  const letter = (company.name.trim()[0] ?? "?").toUpperCase();
  return (
    <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "space-between", padding: 88, background: DEN_GROUND, color: DEN_INK, borderBottom: `14px solid ${accent}` }}>
      <div style={{ width: 150, height: 150, display: "flex", alignItems: "center", justifyContent: "center", borderRadius: 28, background: accent, color: DEN_GROUND, fontSize: 88, fontWeight: 700 }}>{letter}</div>
      <div style={{ display: "flex", fontSize: 84, fontWeight: 700, letterSpacing: -2 }}>{company.name}</div>
    </div>
  );
}
