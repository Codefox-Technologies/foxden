import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { env, renderer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brandOf } from "@/lib/render/brand";
import { overCompany } from "@/lib/render/company-brand";
import { workspaceAdminUrl, workspaceProfile } from "@/lib/settings/workspace";
import { BrandForm, LogoForm } from "@/components/settings/BrandForms";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Brand" };

/**
 * Settings, Brand (design §10), an admin's: the organisation's own name, logo, accent and paper, which
 * its PDFs wear and its rooms will start from. Never Codefox's: what is left unset is Library's own look
 * and the organisation's name. Anyone else is answered as if the page were not there.
 *
 * Connected to Foxden Admin, the company's brand stands under Library's
 * (lib/render/company-brand.ts): a PDF wears the company's logo and accent wherever none is set here, and this page
 * says which of the two come from there, with the way to Admin. What is set here always wins.
 */
export default async function BrandSettingsPage() {
  const user = await requireAdminPageUser();
  const brand = await brandOf(getDb(), user.organisationId);
  const companyBrand = (await workspaceProfile())?.brand ?? null;
  const look = overCompany(brand, companyBrand);
  const adminUrl = workspaceAdminUrl();
  const borrowed = [look.fromCompany.logo && "logo", look.fromCompany.accent && "accent"].filter(Boolean);
  return (
    <SettingsFrame page="brand" manage description="Your company's own look. Its PDFs wear it, and its rooms start from it.">
      <SettingsCard id="brand-preview" title="How a PDF is headed" subtitle={renderer() ? undefined : "PDF export is not set up on this server yet. What you set here is kept for when it is."}>
        <div className="lib-brand-preview" style={look.accent ? ({ "--lib-brand-accent": look.accent } as React.CSSProperties) : undefined}>
          {brand.logo ? <img src={`/api/brand/logo?v=${brand.logo.sha256.slice(0, 12)}`} alt="" /> : look.companyLogoUrl && <img src={look.companyLogoUrl} alt="" />}
          <span className="lib-brand-preview-name">{brand.name}</span>
        </div>
        {borrowed.length > 0 && adminUrl && (
          <p className="fx-hint">
            The {borrowed.join(" and the ")} {borrowed.length > 1 ? "are" : "is"} your company&apos;s, from Foxden Admin, used here until you set your own below. <a className="fx-link" href={adminUrl}>Open Foxden Admin</a>
          </p>
        )}
      </SettingsCard>

      <SettingsCard id="brand-look" title="Name, colour and paper">
        <BrandForm name={brand.ownName} orgName={brand.organisationName} accent={brand.accent} paper={brand.paper} companyAccent={companyBrand?.accent ?? null} />
      </SettingsCard>

      <SettingsCard id="brand-logo" title="Logo" subtitle="It heads the first page of every PDF.">
        <LogoForm logoUrl={brand.logo ? `/api/brand/logo?v=${brand.logo.sha256.slice(0, 12)}` : null} maxKb={env().LIBRARY_BRAND_LOGO_KB} />
      </SettingsCard>
    </SettingsFrame>
  );
}
