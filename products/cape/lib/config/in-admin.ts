import type { SettingsInAdmin } from "@codefox/shared/access";
import { peopleAdminUrl } from "@/lib/config/env";
import { serverSetupUrl, workspaceAdminUrl } from "@/lib/config/org";

export interface CapeInAdmin extends SettingsInAdmin {
  setup: string | null;
}

export function settingsInAdmin(): CapeInAdmin {
  return { people: peopleAdminUrl(), company: workspaceAdminUrl(), setup: serverSetupUrl() };
}
