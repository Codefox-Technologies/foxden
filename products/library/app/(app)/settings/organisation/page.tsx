import type { Metadata } from "next";
import { ORGANIZATION_COPY } from "@codefox/shared/access";
import { requireAdminPageUser, viewerOf } from "@/lib/auth/require";
import { getDb } from "@/lib/db/client";
import { organisationName } from "@/lib/rooms/rooms";
import { COMPANY_NAME_MAX } from "@/lib/settings/company";
import { opensAdmin, workspaceAdminUrl, workspaceProfile } from "@/lib/settings/workspace";
import { CompanyNameForm } from "@/components/settings/CompanyNameForm";
import { NotificationDefaultsSettings } from "@/components/settings/NotificationDefaultsSettings";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { SettingsGroup, SuiteManagedRow } from "@/packages/brand/react/Frame";

export const metadata: Metadata = { title: "Company" };

/**
 * Settings, Company, a manager's: the company's name, and what everyone's notifications are until they choose (§9).
 * Anyone else is answered as if the page were not there.
 *
 * A setting has one home (product owner): connected to Foxden Admin, the company's name is Admin's
 * and reaches Library through the workspace profile, so it is shown without a field, with the way to Admin. A
 * Library running alone keeps its own field (`renameCompany`). The notification defaults are Library's own either
 * way, which is why Library keeps this page (`settingsInAdmin().company` is null).
 */
export default async function CompanySettingsPage() {
  const user = await requireAdminPageUser();
  const own = await organisationName(getDb(), user.organisationId);
  const adminUrl = workspaceAdminUrl();
  const profile = adminUrl ? await workspaceProfile() : null;
  // Only the suite's Owner can open Admin's console; for anyone else who manages Library the link would end at Admin's
  // sign-in, so the row says where the name is set without linking there.
  const linkToAdmin = adminUrl !== null && (await opensAdmin(user));
  return (
    <SettingsFrame page="company" manage>
      {adminUrl ? (
        <section className="lib-section lib-measure" aria-label={ORGANIZATION_COPY.nameLabel}>
          <SettingsGroup>
            <SuiteManagedRow label="Company name" value={profile?.name ?? own} href={linkToAdmin ? adminUrl : null} hint={linkToAdmin ? "Set once in Foxden Admin, for every product." : "Set once in Foxden Admin by the Owner, for every product."} />
          </SettingsGroup>
        </section>
      ) : (
        <SettingsCard id="settings-company-name" title="Company name" subtitle="What emails, rooms and PDFs call your company.">
          <CompanyNameForm name={own} max={COMPANY_NAME_MAX} />
        </SettingsCard>
      )}
      <NotificationDefaultsSettings viewer={viewerOf(user)} />
    </SettingsFrame>
  );
}
