import { redirect } from "next/navigation";
import { Download } from "lucide-react";
import { UpdatesPanel } from "@brand/react/Updates";
import { settingsInAdmin } from "@/modules/access/in-admin";
import { requireAdmin } from "@/lib/session";
import { SettingsPageHeader, SettingsStack } from "../components";
import { SETTINGS_HEADS } from "../heads";

export const dynamic = "force-dynamic";

/**
 * Settings > Updates: the suite's panel (packages/brand/react/Updates.tsx). Admin only, and only on a Fennec
 * running alone: connected to Codefox Admin, its console updates and restarts every product from one page, so
 * there is no Updates page here (a setting has one home) and this address leads to Admin.
 */
export default async function UpdatesPage() {
  await requireAdmin();
  const inAdmin = settingsInAdmin().updates;
  if (inAdmin) redirect(inAdmin);
  return (
    <div>
      <SettingsPageHeader icon={Download} title={SETTINGS_HEADS.updates.title} description={SETTINGS_HEADS.updates.description} />
      <SettingsStack>
        <UpdatesPanel app="fennec" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET" />
      </SettingsStack>
    </div>
  );
}
