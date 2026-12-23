import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { CorsacConnection } from "@/components/settings/CorsacConnection";
import { FennecConnection } from "@/components/settings/FennecConnection";
import { SuiteSettings } from "@/components/settings/SuiteSettings";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Connections" };

/**
 * A manager's page; anyone else is answered as if it were not there. Connected to Foxden Admin, the
 * server's facts are Admin's to show, so Fennec's and email's state are not drawn, and Corsac's card only
 * while there is a step to take.
 */
export default async function ConnectionsSettingsPage() {
  await requireAdminPageUser();
  const setupUrl = serverSetupUrl();
  return (
    <SettingsFrame page="connections" manage description="How Vulpes works with the other Foxden apps.">
      <FennecConnection pairing={!setupUrl} />
      <CorsacConnection adminProductsUrl={setupUrl ? `${new URL(setupUrl).origin}/products` : null} />
      <SuiteSettings />
    </SettingsFrame>
  );
}
