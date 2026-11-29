import type { SettingsInAdmin } from "@codefox/shared/access";
import { env, type Env } from "@/lib/config/env";
import { adminPeopleUrl } from "@/lib/people/from-admin";

/**
 * What this Library hands to Foxden Admin, and where each lives there (`SettingsInAdmin`): People while Admin manages
 * people. Library keeps its Company page: the notification defaults on it are its own. A Library running alone
 * answers null for both.
 */
export function settingsInAdmin(e: Env = env()): SettingsInAdmin {
  return { people: adminPeopleUrl(e), company: null };
}
