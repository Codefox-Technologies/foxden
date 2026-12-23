import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SettingsSection } from "@/components/settings/Section";
import { UpdatesPanel } from "@/packages/brand/react/Updates";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { requireManagerPageUser } from "@/lib/auth/require";
import { settingsPage } from "@/lib/settings/pages";
import { serverSetupUrl } from "@/lib/settings/workspace";

export const metadata: Metadata = { title: "Updates" };
export const dynamic = "force-dynamic";

/** Only while Growth runs alone: connected, this address leads to Foxden Admin, which updates every product. */
export default async function UpdatesPage() {
  const user = await requireManagerPageUser();
  const server = serverSetupUrl();
  if (server) redirect(server);
  const page = settingsPage("updates");
  return (
    <SettingsFrame user={user} current="updates">
      <SettingsSection titleHidden title={page.label}>
        <UpdatesPanel app="growth" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
      </SettingsSection>
    </SettingsFrame>
  );
}
