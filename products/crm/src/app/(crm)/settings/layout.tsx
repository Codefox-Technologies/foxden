import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { features } from "@/config/env";
import { SettingsNav } from "./nav";
import { settingsInAdmin } from "@/modules/access/in-admin";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const metadata = { title: "Settings" };

/**
 * Settings in the redesign's page shape (FNC-239): the title with one line
 * under it, then the menu beside the screen it opens. Below 1280px (a phone, a
 * tablet, a small laptop beside the app's rail) the menu is a select over the
 * screen, which keeps the screen's full width (at 1024 the menu left
 * the screens under 500px).
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const [user, t] = await Promise.all([requireUser(), getTranslations("settings")]);
  return (
    <div className="mx-auto w-full max-w-[1360px]">
      <HeadBand composition="workspace">
        <PageHeader
          title={t("title")}
          description={t("subtitle")}
        />
      </HeadBand>
      <div className="grid min-w-0 gap-6 xl:grid-cols-[220px_minmax(0,1fr)] xl:gap-8">
        <SettingsNav isAdmin={user.role === "admin"} modules={features.enabledModules()} inAdmin={settingsInAdmin()} />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
