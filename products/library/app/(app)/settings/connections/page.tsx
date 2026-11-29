import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { CorsacConnection } from "@/components/settings/CorsacConnection";
import { FennecConnection } from "@/components/settings/FennecConnection";
import { SuiteSettings } from "@/components/settings/SuiteSettings";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Connections" };

/**
 * Settings, Connections, a manager's: the other Codefox products Library works with (Fennec, Corsac) and which
 * products' records a page can link to (phase 4), a card each. Anyone else is answered as if the page were not there.
 *
 * Connected to Foxden Admin, the server's facts are Admin's to show (a setting has one home; product owner):
 * whether Fennec is connected is not drawn here (nor is email, which has its own page only on a
 * Library running alone), and Corsac's card is drawn only while there is a step to take, which it names. What stays is Library's own to decide: who manages the spaces
 * Fennec's companies make, making those spaces, and which products' records a page may link to. A Library running
 * alone draws every card.
 */
export default async function ConnectionsSettingsPage() {
  await requireAdminPageUser();
  // Decision 5 of the settings ruling: with Foxden Admin connected, its
  // server page is the one place that shows the server's settings for every product.
  const setupUrl = serverSetupUrl();
  return (
    <SettingsFrame page="connections" manage description="How Vulpes works with the other Foxden apps.">
      <FennecConnection pairing={!setupUrl} />
      <CorsacConnection adminProductsUrl={setupUrl ? `${new URL(setupUrl).origin}/products` : null} />
      <SuiteSettings />
    </SettingsFrame>
  );
}
