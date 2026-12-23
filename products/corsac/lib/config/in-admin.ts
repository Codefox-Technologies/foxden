import type { SettingsInAdmin } from "@codefox/shared/access";
import { peopleFromAdmin } from "@/lib/access/people-from-admin";
import { adminConnected, centralDirectoryConfig, env } from "@/lib/config/env";
import { serverSetupUrl, workspaceAdminUrl } from "@/lib/config/org";

/** Null for a Corsac running alone, which keeps its own pages. */
export function settingsInAdmin(): SettingsInAdmin {
  const directory = centralDirectoryConfig();
  return {
    people: peopleFromAdmin() && directory ? directory.adminUrl : null,
    company: workspaceAdminUrl(),
  };
}

/** Admin updates every product, so a connected Corsac draws no Updates row. Null for a Corsac running alone. */
export function updatesInAdmin(): string | null {
  return serverSetupUrl();
}

/** Null for a Corsac running alone, where `foxden email` sets it (`MailOffHowTo`). */
export function mailSetupInAdmin(): string | null {
  const e = env();
  return adminConnected(e) ? `${e.CODEFOX_AUTH_ORIGIN!.replace(/\/+$/, "")}/server/connections#email` : null;
}
