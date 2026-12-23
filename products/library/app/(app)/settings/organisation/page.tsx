import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { env, renderer } from "@/lib/config/env";
import { getDb } from "@/lib/db/client";
import { brandOf } from "@/lib/render/brand";
import { overCompany } from "@/lib/render/company-brand";
import { COMPANY_NAME_MAX } from "@/lib/settings/company";
import { settingsInAdmin } from "@/lib/settings/in-admin";
import { opensAdmin, workspaceProfile } from "@/lib/settings/workspace";
import { BrandForm, LogoForm } from "@/components/settings/BrandForms";
import { CompanyNameForm } from "@/components/settings/CompanyNameForm";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Company" };

/**
 * A manager's page; anyone else is answered as if it were not there. Connected to Foxden Admin, the name
 * and brand are Admin's, and this edits only what a PDF wears over them (lib/render/company-brand.ts).
 */
export default async function CompanySettingsPage() {
  const user = await requireAdminPageUser();
  const brand = await brandOf(getDb(), user.organisationId);
  const companyUrl = settingsInAdmin().company;
  const companyBrand = (await workspaceProfile())?.brand ?? null;
  const look = overCompany(brand, companyBrand);
  const borrowed = [look.fromCompany.logo && "logo", look.fromCompany.accent && "accent", look.fromCompany.paper && "paper size"].filter(Boolean);
  return (
    <SettingsFrame page={companyUrl ? "brand" : "company"} manage>
      {!companyUrl && (
        <SettingsCard id="settings-company-name" title="Company name" subtitle="What emails, rooms and PDFs call your company.">
          <CompanyNameForm name={brand.organisationName} max={COMPANY_NAME_MAX} />
        </SettingsCard>
      )}

      <SettingsCard id="brand-look" title="On PDFs and rooms" subtitle={renderer() ? undefined : "PDF export is not set up on this server yet. What you set here is kept for when it is."}>
        <div className="lib-stack lib-setting-body">
          <div className="lib-brand-preview" style={look.accent ? ({ "--lib-brand-accent": look.accent } as React.CSSProperties) : undefined}>
            {brand.logo ? <img src={`/api/brand/logo?v=${brand.logo.sha256.slice(0, 12)}`} alt="" /> : look.companyLogoUrl && <img src={look.companyLogoUrl} alt="" />}
            <span className="lib-brand-preview-name">{brand.name}</span>
          </div>
          {borrowed.length > 0 && companyUrl && (
            <p className="fx-hint">
              The {borrowed.length > 1 ? `${borrowed.slice(0, -1).join(", the ")} and the ${borrowed.at(-1)}` : borrowed[0]} {borrowed.length > 1 ? "are" : "is"} your company&apos;s, from Foxden Admin, used here until you set your own below.
              {(await opensAdmin(user)) && <> <a className="fx-link" href={companyUrl}>Open Foxden Admin</a></>}
            </p>
          )}
          <BrandForm name={brand.ownName} orgName={brand.organisationName} accent={brand.accent} paper={brand.paper} companyAccent={companyBrand?.accent ?? null} companyPaper={companyBrand?.paper ?? null} connected={companyUrl !== null} />
        </div>
      </SettingsCard>

      <SettingsCard id="brand-logo" title="Logo" subtitle="It heads the first page of every PDF.">
        <LogoForm logoUrl={brand.logo ? `/api/brand/logo?v=${brand.logo.sha256.slice(0, 12)}` : null} maxKb={env().LIBRARY_BRAND_LOGO_KB} />
      </SettingsCard>
    </SettingsFrame>
  );
}
