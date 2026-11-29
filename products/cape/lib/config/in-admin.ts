import type { SettingsInAdmin } from "@codefox/shared/access";
import { peopleAdminUrl } from "@/lib/config/env";
import { serverSetupUrl, workspaceAdminUrl } from "@/lib/config/org";

/**
 * The suite's two pages (`SettingsInAdmin`) and one more that Cape hands over: `setup`, Admin's Workspace setup page
 * while Admin is connected. It is where the server's own facts live (sign-in, the links between products), and where
 * Cape's Updates section leads (product owner: Admin's console updates and restarts every product from
 * one page, so a connected product draws no Updates tab of its own).
 */
export interface CapeInAdmin extends SettingsInAdmin {
  setup: string | null;
}

/**
 * What this Cape hands to Codefox Admin, and where each lives there: People while Admin manages people, Company and
 * the server's setup while Admin is connected. A Cape running alone answers null for all three and keeps every section.
 */
export function settingsInAdmin(): CapeInAdmin {
  return { people: peopleAdminUrl(), company: workspaceAdminUrl(), setup: serverSetupUrl() };
}
