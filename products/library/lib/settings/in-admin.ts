import type { SettingsInAdmin } from "@codefox/shared/access";
import { env, type Env } from "@/lib/config/env";
import { adminPeopleUrl } from "@/lib/people/from-admin";
import { workspaceAdminUrl } from "./workspace";

export function settingsInAdmin(e: Env = env()): SettingsInAdmin {
  return { people: adminPeopleUrl(e), company: workspaceAdminUrl() };
}
