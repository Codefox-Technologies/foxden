import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { features } from "@/config/env";
import { requireUser } from "@/lib/session";
import { getSettings } from "@/modules/settings/registry";
import { PAGES, firstShownHref, hiddenPages, type PageKey } from "@/modules/settings/pages";
import { RecordNotFound } from "@/components/route-states";
import { ShowForTeamButton } from "@/components/sidebar-customise";

/** The pages nobody sees on this request: switched off in Settings, or by the box. */
export async function hiddenNow(): Promise<Set<PageKey>> {
  const { pagesOff } = await getSettings(db);
  return hiddenPages(pagesOff, features.enabledModules());
}

/**
 * A page an admin hid for the team (the sidebar item's ⋯, Corwin it was
 * Settings, Pages): its address shows this instead of the page, with nothing
 * deleted, and an admin's Show it for the team brings everything back.
 *
 * Read in each page's own `layout.tsx` rather than in `(crm)/layout.tsx` or the
 * proxy. The CRM layout is kept across client navigations, so it never sees
 * which page is being entered, and the proxy stays off the database (see its
 * header). A segment's layout renders every time somebody enters it.
 *
 * A module switched off on the box never gets here: its own layout's
 * `notFound()` comes first, as it always has.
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
