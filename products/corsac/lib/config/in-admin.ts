import type { SettingsInAdmin } from "@codefox/shared/access";
import { peopleFromAdmin } from "@/lib/access/people-from-admin";
import { adminConnected, centralDirectoryConfig, env } from "@/lib/config/env";
import { serverSetupUrl, workspaceAdminUrl } from "@/lib/config/org";

/**
 * What this Corsac hands to Codefox Admin, and where each lives there (`SettingsInAdmin`): People while Admin manages
 * people, Company while Admin is connected. A Corsac running alone answers null for both and keeps every page.
 */
export function settingsInAdmin(): SettingsInAdmin {
  const directory = centralDirectoryConfig();
  return {
    people: peopleFromAdmin() && directory ? directory.adminUrl : null,
    company: workspaceAdminUrl(),
  };
}

/**
 * Where Updates lives while Codefox Admin is connected (product owner): Admin shows every product's
 * version and updates from one page, so a connected Corsac draws no Updates row and `/settings/updates` leads there.
 * Null for a Corsac running alone, which keeps its own Updates page. The address is the one Admin's server setup is
 * reached at; the shared `SettingsInAdmin` has no field for it.
 */
export function updatesInAdmin(): string | null {
  return serverSetupUrl();
}

/**
 * Where the server's email sender is set while Foxden Admin is connected: its Server, Connections page, which the
 * Owner reaches. Null for a Corsac running alone, where `foxden email` sets it (`MailOffHowTo`).
 */
export function mailSetupInAdmin(): string | null {
  const e = env();
  return adminConnected(e) ? `${e.CODEFOX_AUTH_ORIGIN!.replace(/\/+$/, "")}/server/connections#email` : null;
}
