import { getTranslations } from "next-intl/server";
import { db } from "@/db/client";
import { getSettings } from "@/modules/settings/registry";
import { aiOn } from "@/modules/dashboards/builtins";
import { canDeleteDashboard, canEditDashboard, listDashboards, type Viewer } from "@/modules/dashboards/service";
import { templates } from "@/modules/dashboards/templates";
import { DashboardSwitcher, type SwitcherItem } from "./switcher";

/**
 * The switcher's data, read by each dashboard page rather than by a layout: a
 * layout's error skips its segment's error.tsx, so a broken switcher there
 * would take the built-in page down with it. Here a failure costs only the
 * list, which falls back to the built-in alone.
 */
export async function DashboardSwitcherSlot({
  current,
  currentName,
  viewer,
}: {
  current: string | null;
  currentName?: string;
  viewer: Viewer;
}) {
  const t = await getTranslations("dashboards");
  let items: SwitcherItem[] = [];
  try {
    items = (await listDashboards(db, viewer)).map((d) => ({
      id: d.id,
      name: d.name,
      mine: d.mine,
      template: d.isTemplate,
      canEdit: canEditDashboard(d, viewer),
      canDelete: canDeleteDashboard(d, viewer),
    }));
  } catch (err) {
    console.error("[dashboards] the switcher could not list dashboards", err);
  }
  return (
    <DashboardSwitcher
      current={current}
      currentName={currentName ?? t("builtIn")}
      items={items}
      templates={templates(aiOn(), await getSettings(db)).map(({ key, name }) => ({ key, name }))}
      teamTemplates={items.filter((d) => d.template).map(({ id, name }) => ({ id, name }))}
    />
  );
}
