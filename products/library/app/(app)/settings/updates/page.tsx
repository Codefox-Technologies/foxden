import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPageUser } from "@/lib/auth/require";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { UpdatesPanel } from "@/packages/brand/react/Updates";

export const metadata: Metadata = { title: "Updates" };

/**
 * Settings, Updates, an admin's: which build this install runs, whether a newer one is out, and the button that
 * moves it (the suite's panel, packages/brand/react/Updates.tsx; the route is app/api/settings/updates).
 * Anyone else is answered as if the page were not there.
 *
 * Connected to Foxden Admin, this is not Library's page (a setting has one home; product owner):
 * Admin's console updates and restarts every product, so a manager who lands here is sent to Admin.
 */
export default async function UpdatesSettingsPage() {
  await requireAdminPageUser();
  const inAdmin = serverSetupUrl();
  if (inAdmin) redirect(inAdmin);
  return (
    <SettingsFrame page="updates" manage description="Which version is running, and whether a newer one is out.">
      {/* The page's own heading already says Updates: the section is named, not headed a second time. */}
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
