import type { SettingsInAdmin } from "@codefox/shared/access";
import { centralDirectoryConfig, features } from "@/config/env";
import { serverSetupUrl, workspaceAdminUrl } from "./workspace-profile";

/** Admin updates and restarts every product from one page. */
export interface FennecSettingsInAdmin extends SettingsInAdmin {
  updates: string | null;
}

/** A Fennec running alone answers null for each and keeps every page. */
export function settingsInAdmin(): FennecSettingsInAdmin {
  const directory = centralDirectoryConfig();
  return {
    people: features.peopleFromAdmin() && directory ? directory.adminUrl : null,
    company: workspaceAdminUrl(),
    updates: serverSetupUrl(),
  };
}
