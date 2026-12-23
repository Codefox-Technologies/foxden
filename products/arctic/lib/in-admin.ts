import "server-only";
import type { SettingsInAdmin } from "@codefox/shared/access";
import { adminFeed } from "./admin-feed";
import { adminSetupUrl } from "./ai-error-messages";
import { adminPeopleUrl, peopleManagedBy } from "./people-from-admin";

/**
 * People, while Admin manages people. Company stays here: the default sharing on it is Arctic's own. Null for
 * both when Arctic runs alone.
 */
export function settingsInAdmin(): SettingsInAdmin {
  return { people: peopleManagedBy() === "admin" ? adminPeopleUrl() : null, company: null };
}

/**
 * Null while Admin is not connected. Arctic keeps its own Updates page either way, because its
 * automatic-updates switch is its own setting: the box updater ignores `UPDATER_AUTO_UPDATE` for Arctic.
 */
export function serverSetupUrl(): string | null {
  return adminFeed() ? adminSetupUrl(process.env) : null;
}
