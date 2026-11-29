import type { Metadata } from "next";
import { requireAdminPageUser } from "@/lib/auth/require";
import { SettingsCard } from "@/components/settings/SettingsCard";
import { SettingsFrame } from "@/components/settings/SettingsFrame";
import { ApplySetup, DownloadSetup } from "@/components/settings/SetupTransfer";
import { BRAIN_CAPABILITIES, CAPABILITIES } from "@/lib/brain/settings";
import { Facts } from "@/packages/brand/react/Frame";

export const metadata: Metadata = { title: "Setup file" };

/**
 * Settings, Setup file, a manager's (build phase release 6): everything chosen in Settings as one
 * file, downloaded to keep or to set up another Vulpes the same way, and applied to bring a setup in. Applying always
 * shows what would change first, and nothing is ever deleted. Anyone else is answered as if the page were not there.
 */
export default async function SetupSettingsPage() {
  await requireAdminPageUser();
  return (
    <SettingsFrame page="setup" manage description="Everything chosen in Settings as one file: keep a copy, set up another Vulpes the same way, or put this one back as it was.">
      <SettingsCard id="setup-download" title="Download this setup" subtitle="One file with how Vulpes is set up today." actions={<DownloadSetup />}>
        <Facts
          items={[
            { label: "It holds", value: "Space types and what AI may do in each, spaces and their settings, templates, room types, the brand, Search and Ask, notification defaults, the brain, and links to other products." },
            { label: "It never holds", value: "People, pages, files or passwords." },
          ]}
        />
      </SettingsCard>
      <SettingsCard id="setup-apply" title="Apply a setup" subtitle="Choose a setup file. You see everything it would change before anything does, and nothing is ever deleted." actions={<ApplySetup brainNames={Object.fromEntries(BRAIN_CAPABILITIES.map((c) => [c, CAPABILITIES[c].name]))} />} />
    </SettingsFrame>
  );
}
