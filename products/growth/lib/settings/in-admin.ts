import type { SettingsInAdmin } from "@codefox/shared/access";
import { adminPeopleUrl, env, type Env } from "@/lib/config/env";
import { workspaceAdminUrl } from "./workspace";

/**
 * What this Growth hands to Foxden Admin, and where each lives there: People while `PEOPLE_MANAGED_BY=admin`, and
 * Company while Admin is connected. A Growth running alone answers null for both and keeps both pages.
 */
export function settingsInAdmin(e: Env = env()): SettingsInAdmin {
  return { people: adminPeopleUrl(e), company: workspaceAdminUrl() };
}
