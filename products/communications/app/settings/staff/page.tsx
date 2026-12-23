import { SettingsPanel } from "@/components/settings/SettingsWorkspace";
import { centralStatusGovernance } from "@/lib/access/feed";
import { INBOXES_PAGE } from "@/components/settings/staff-roles";
import { centralStaffGovernance } from "@/lib/config";
// People while Culpeo manages its own; while Foxden Admin manages people, what is left here is which inboxes each
// person sees (`staffScreen`), and the menu's People row leads to Admin.
export function generateMetadata() {
  return { title: centralStaffGovernance() ? INBOXES_PAGE : "People" };
}
export default function StaffSettingsPage() {
  return <SettingsPanel section="staff" adminUrl={centralStaffGovernance()?.adminUrl ?? null} statusInAdmin={centralStatusGovernance() !== null} />;
}
