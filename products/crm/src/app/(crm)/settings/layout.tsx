import { getTranslations } from "next-intl/server";
import { requireUser } from "@/lib/session";
import { features } from "@/config/env";
import { SettingsNav } from "./nav";
import { settingsInAdmin } from "@/modules/access/in-admin";
import { accountFace } from "@/modules/access/workspace-profile";
import { HeadBand } from "@brand/react/Frame";
import { PageHeader } from "@brand/react/feedback";

export const metadata = { title: "Settings" };

/**
 * Only the suite's Owner is offered People, Company and the Server row into Admin's console. Below 1280px
 * the menu is one row over the screen.
 */
export default async function SettingsLayout({ children }: { children: React.ReactNode }) {
  const [user, t] = await Promise.all([requireUser(), getTranslations("settings")]);
  const face = await accountFace({ email: user.email, name: user.name });
  return (
    <div className="mx-auto w-full max-w-[1360px]">
      <HeadBand composition="workspace">
        <PageHeader
          title={t("title")}
          description={t("subtitle")}
        />
      </HeadBand>
      <div className="grid min-w-0 gap-6 xl:grid-cols-[220px_minmax(0,1fr)] xl:gap-8">
        <SettingsNav isAdmin={user.role === "admin"} opensAdmin={face.owner === true} modules={features.enabledModules()} inAdmin={settingsInAdmin()} />
        <div className="min-w-0">{children}</div>
      </div>
    </div>
  );
}
