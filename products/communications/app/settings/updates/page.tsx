import { SettingsPanel } from "@/components/settings/SettingsWorkspace";
export const metadata = { title: "Updates" };
// Only while Culpeo runs alone: connected to Foxden Admin, proxy.ts sends this address to Admin's own page.
export default function UpdatesSettingsPage() {
  return <SettingsPanel section="updates" />;
}
