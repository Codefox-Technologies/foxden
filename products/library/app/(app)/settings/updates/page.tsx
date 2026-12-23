import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPageUser } from "@/lib/auth/require";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { UpdatesPanel } from "@/packages/brand/react/Updates";

export const metadata: Metadata = { title: "Updates" };

/**
 * An admin's page; anyone else is answered as if it were not there. Connected to Foxden Admin, a manager
 * is sent there, since Admin updates every product.
 */
export default async function UpdatesSettingsPage() {
  await requireAdminPageUser();
  const inAdmin = serverSetupUrl();
  if (inAdmin) redirect(inAdmin);
  return (
    <SettingsFrame page="updates" manage description="Which version is running, and whether a newer one is out.">
      <section className="lib-section lib-measure" aria-label="Updates">
        <UpdatesPanel app="library"
          endpoint="/api/settings/updates"
          secretVar="UPDATER_SECRET"
          restartWarning="A restart briefly disconnects anyone editing a page. Edits they were told are saved are kept, and unsent ones are replayed when they reconnect."
        />
      </section>
    </SettingsFrame>
  );
}
