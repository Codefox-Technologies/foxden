import { ToggleRight } from "lucide-react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { features } from "@/config/env";
import { requireAdmin } from "@/lib/session";
import { getSettings } from "@/modules/settings/registry";
import { SettingsPageHeader, SettingsStack } from "../components";
import { PageSwitches } from "./page-switches";

export const dynamic = "force-dynamic";

/**
 * The CRM Copilot's switch, and where the pages went (Corwin: Settings
 * holds the model and the process only). Which pages the team sees is set on
 * the sidebar now, from each item's ⋯ (Hide for the team) and Customise
 * sidebar (Show for the team), writing the same `pages_off` setting an agent
 * changes with `set_sidebar_layout`'s teamOff or `set_setting`.
 *
 * An admin's screen, as Options is, because it decides what everybody sees.
 */
export default async function PagesPage() {
  await requireAdmin();
  const [{ copilot }, t] = await Promise.all([getSettings(db), getTranslations("pageSwitches")]);
  return (
    <div>
      <SettingsPageHeader icon={ToggleRight} title={t("title")} description={t("description")} />
      <SettingsStack>
        {/* Pages are hidden for the team from the sidebar now (Corwin). */}
        <p className="text-sm text-muted-foreground" data-sidebar-pointer="">{t("sidebarPointer")}</p>
        <PageSwitches
          copilot={{
            on: copilot,
            // Why the switch cannot turn it on here: off on the box, or no AI to answer with.
            locked: !features.module("copilot") ? "server" : !features.llm() ? "noAi" : null,
          }}
        />
        {/* The team's starting Overview is set on the Overview itself: Edit, then Save for Everyone (Corwin). */}
        <p className="text-sm text-muted-foreground" data-overview-pointer="">{t("overviewPointer")}</p>
      </SettingsStack>
    </div>
  );
}
