import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireAdminPageUser } from "@/lib/auth/require";
import { serverSetupUrl } from "@/lib/settings/workspace";
import { EmailConnection } from "@/components/settings/EmailConnection";
import { SettingsFrame } from "@/components/settings/SettingsFrame";

export const metadata: Metadata = { title: "Email" };

/**
 * Settings, Email, a manager's, on a Library running alone: whether mail is set up, the address it comes from, and
 * a test message. Anyone else is answered as if the page were not there.
 *
 * Connected to Foxden Admin, whether mail is set up is a fact about the server, which Admin shows for every product
 * (a setting has one home; product owner): this is not Library's page then, and a manager who lands
 * here is sent to Admin.
 */
export default async function EmailSettingsPage() {
  await requireAdminPageUser();
  const inAdmin = serverSetupUrl();
  if (inAdmin) redirect(inAdmin);
  return (
    <SettingsFrame page="email" manage description="Whether Vulpes can send mail: share links to people outside, the codes that check their address, and notifications.">
      <EmailConnection />
    </SettingsFrame>
  );
}
