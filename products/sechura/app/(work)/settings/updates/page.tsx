import { SettingsPage } from "@/components/config/SettingsPage";
import { redirect } from "next/navigation";
import { SETTINGS_PAGE_NAMES } from "@codefox/shared/access/ia.ts";
import { requirePageActor } from "@/lib/auth/page";
import { serverSetupUrl } from "@/lib/in-admin";
import { UpdatesPanel } from "@/packages/brand/react/Updates";

export const metadata = { title: "Updates" };

export default async function UpdatesPage() {
  const actor = await requirePageActor("/settings/updates");
  if (actor.principal.kind !== "member" || actor.principal.role !== "admin") redirect("/");
  const url = serverSetupUrl();
  if (url) redirect(url);
  return (
    <SettingsPage className="wl-settings sx-settings" title={SETTINGS_PAGE_NAMES.updates}>
      <UpdatesPanel app="sechura" endpoint="/api/settings/updates" secretVar="UPDATER_SECRET"
        restartWarning="Changes pause while active work finishes and the new version starts." />
    </SettingsPage>
  );
}
