import { SubmitButton } from "@brand/react/ActionForm";
import { Chip, Input, buttonClass } from "@brand/react/controls";
import { FormActions } from "@brand/react/FormLayout";
import { SettingsGroup, SettingsRow } from "@brand/react/Frame";
import { Icon } from "@brand/react/icons";
import { ReadOnlyNote } from "@brand/react/Notice";
import { WORKSPACE_NAME_MAX } from "@codefox/shared/contracts/workspace-profile.ts";
import { nameWorkspaceAction } from "@/app/(console)/actions";
import { ActionForm } from "@/components/action-form";
import { EditBrand } from "@/components/edit-brand";
import { WorkspaceHeader } from "@/components/workspace";
import { db } from "@/db/client";
import { requireAdmin } from "@/lib/session";
import { LOGO_MAX_BYTES, getOrgBrand, logoUrl } from "@/modules/brand/service";
import { getOrg } from "@/modules/orgs/service";

export const metadata = { title: "Company" };
export const dynamic = "force-dynamic";

/**
 * Who the company is, as every product shows it: its name, and its brand. Set once here; a connected product reads
 * both (`contracts/workspace-profile.ts`) and shows them without an edit button of its own. The name comes first and
 * is edited in its row; the brand is four values read here and changed together in one dialog, whose fields carry
 * the hints (where each shows up), so a row says it once.
 */
export default async function CompanySettings() {
  const admin = await requireAdmin();
  const [org, brand] = await Promise.all([getOrg(db, admin.orgId), getOrgBrand(db, admin.orgId)]);
  // The logo is drawn from the route the products fetch it from, so what an owner sees here is what they wear.
  const logo = brand.logo ? logoUrl(brand.logo.sha256) : null;
  const canWrite = admin.role === "owner";
  if (!org) return null;

  return (
    <div className="admin-page">
      <WorkspaceHeader title="Company" description="Your name and brand, in every product." />
      <div className="admin-settings">
        {!canWrite && <ReadOnlyNote>Only an Owner can change these.</ReadOnlyNote>}

        {canWrite ? (
          <ActionForm action={nameWorkspaceAction} submitLabel="Save" hideSubmit>
            <SettingsGroup>
              <SettingsRow
                icon={<Icon name="building" />}
                label="Company name"
                hint="Shown in every product, in emails and on documents."
                control={<Input id="company-name" className="admin-row-input" name="company" required maxLength={WORKSPACE_NAME_MAX} defaultValue={org.name} autoComplete="organization" />}
              >
                <SubmitButton className={buttonClass({ variant: "primary" })} pendingLabel="Saving…">Save</SubmitButton>
              </SettingsRow>
            </SettingsGroup>
          </ActionForm>
        ) : (
          <SettingsGroup>
            <SettingsRow icon={<Icon name="building" />} label="Company name" hint="Shown in every product, in emails and on documents.">{org.name}</SettingsRow>
          </SettingsGroup>
        )}

        <SettingsGroup title="Brand">
          <SettingsRow dense icon={<Icon name="image" />} label="Logo">
            {/* eslint-disable-next-line @next/next/no-img-element -- served by Admin's own logo route, at the size it is stored */}
            {logo ? <img className="admin-brand-logo" src={logo} alt={`${org.name} logo`} /> : <Chip tone="neutral">Not set</Chip>}
          </SettingsRow>
          <SettingsRow dense icon={<Icon name="palette" />} label="Brand colour">
            {brand.accent ? <span className="admin-brand-colour"><span className="admin-brand-swatch" style={{ backgroundColor: brand.accent }} aria-hidden="true" />{brand.accent}</span> : <Chip tone="neutral">Each product&rsquo;s own</Chip>}
          </SettingsRow>
          <SettingsRow dense icon={<Icon name="file-text" />} label="Paper size">
            {brand.paper ?? <Chip tone="neutral">Each product&rsquo;s own</Chip>}
          </SettingsRow>
          <SettingsRow dense icon={<Icon name="mail" />} label="Support address">
            {brand.supportEmail ?? <Chip tone="neutral">Not set</Chip>}
          </SettingsRow>
          {canWrite && (
            <FormActions className="admin-group-foot">
              <EditBrand orgId={org.id} logo={logo} logoMaxBytes={LOGO_MAX_BYTES} accent={brand.accent} paper={brand.paper} supportEmail={brand.supportEmail} />
            </FormActions>
          )}
        </SettingsGroup>
      </div>
    </div>
  );
}
