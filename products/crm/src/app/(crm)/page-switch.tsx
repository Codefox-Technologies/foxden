import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { getSettings } from "@/modules/settings/registry";
import { PAGES, firstShownHref, hiddenPages, type PageKey } from "@/modules/settings/pages";
import { RecordNotFound } from "@/components/route-states";
import { ShowForTeamButton } from "@/components/sidebar-customise";

export async function hiddenNow(): Promise<Set<PageKey>> {
  const { pagesOff } = await getSettings(db);
  return hiddenPages(pagesOff, features.enabledModules());
}

/**
 * Shown in place of a page an admin hid for the team; nothing is deleted. Read in each page's own
 * `layout.tsx`: the CRM layout is kept across client navigations, so it never sees which page is being
 * entered, and the proxy stays off the database. A module switched off never gets here: its layout's
 * `notFound()` comes first.
 */
export async function PageSwitch({ page, children }: { page: PageKey; children: ReactNode }) {
  const hidden = await hiddenNow();
  if (!hidden.has(page)) return children;
  const [user, t, nav] = await Promise.all([requireUser(), getTranslations("pageSwitches"), getTranslations("nav")]);
  const home = firstShownHref(hidden);
  const homeKey = PAGES.find((p) => p.href === home)?.key;
  const back = { href: home, label: t("goTo", { page: homeKey ? nav(homeKey) : nav("settings") }) };
  return (
    <RecordNotFound
      title={t("offTitle")}
      hint={t(user.role === "admin" ? "offHintManage" : "offHint", { page: nav(page) })}
      action={user.role === "admin" ? <ShowForTeamButton page={page} label={t("showForTeam")} /> : undefined}
      links={[back]}
    />
  );
}
