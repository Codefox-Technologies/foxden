import type { SettingsInAdmin } from "@codefox/shared/access";
import { adminPeopleUrl } from "@/lib/config/env";

export function settingsInAdmin(): SettingsInAdmin {
  return { people: adminPeopleUrl(), company: null };
}
