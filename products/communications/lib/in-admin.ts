import type { SettingsInAdmin } from "@codefox/shared/access";
import { centralStaffGovernance } from "@/lib/config";
import { workspaceAdminUrl } from "@/lib/org";

/**
 * What this Culpeo hands to Foxden Admin, and where each lives there (`SettingsInAdmin`): People while Admin manages
 * people (`STAFF_MANAGED_BY=admin`), Company while Admin is connected. A Culpeo running alone answers null for both
 * and keeps every page. Updates follow the address Culpeo already holds for Admin's server pages (`serverSetupUrl`,
 * `lib/org.ts`), as in every product.
 *
 * Which inboxes each person sees stays Culpeo's either way: Admin holds the people, never an inbox.
 */
export function settingsInAdmin(): SettingsInAdmin {
  const central = centralStaffGovernance();
  return { people: central ? `${central.adminUrl}/people` : null, company: workspaceAdminUrl() };
}
