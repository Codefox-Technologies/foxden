import { getTranslations } from "next-intl/server";
import { businessWallClock } from "@/common/business-days";
import type { DashboardFilters, UnparsedWidget, Widget } from "@/modules/dashboards/spec";
import { widgetHints, type ResolvedFilters } from "@/modules/dashboards/widgets";
import { recordsUrl, type BodyOptions } from "./widget-body";
import { Clock, datesLabel } from "./viz";

/**
 * What a widget's body is drawn with on its dashboard: the click-through to its
 * records, the clock in its head, whose numbers and which period it names. One
 * place for the page and for one card drawn again in edit mode (an added,
 * duplicated, changed or renamed card, Corwin), so a card drawn alone is
 * the card the page draws and nothing moves when the page is drawn again.
 */
export async function slotOptions({
  dashboardId,
  filters,
  resolved,
  now,
  kept,
  repPage,
  ownerName,
}: {
  dashboardId: string;
  filters: DashboardFilters;
  resolved: ResolvedFilters;
  now: Date;
  /** The URL's filters and the open tab, which a click-through keeps. */
  kept: Record<string, string | string[]>;
  repPage: number;
  /** The one rep the owner filter names, when it names one. */
  ownerName?: string;
}): Promise<(widget: Widget | UnparsedWidget, widgetId: string) => BodyOptions> {
  const t = await getTranslations("dashboards");
  // The panels that name whose numbers they show read one person; with several they show the team.
  const ownerLabel = resolved.ownerId ? (ownerName ?? t("onePerson")) : undefined;
  const range = filters.range ?? "this_month";
  const periodLabel =
    range === "custom" && filters.from && filters.to
      ? t("rangeCustomLabel", { from: filters.from, to: filters.to })
      : t(`ranges.${range === "custom" ? "this_month" : range}`);
  // Which clock each widget reads, in its head: the dashboard's dates, its own period, or now.
  const dates = datesLabel(
    { from: businessWallClock(resolved.window.from, "00:00"), to: businessWallClock(resolved.window.to, "00:00") },
    now,
  );
  const clockFor = (widget: Widget | UnparsedWidget) => {
    if (widget.kind === "unparsed" || widget.kind === "text") return undefined;
    const hints = widgetHints(widget, resolved);
    return hints.includes("live") ? (
      <Clock now>{t("hints.live")}</Clock>
    ) : hints.includes("own_period") ? (
      <Clock>{t("hints.own_period")}</Clock>
    ) : (
      <Clock>{dates}</Clock>
    );
  };
  return (widget, widgetId) => ({
    recordsHref: (pick) => recordsUrl(dashboardId, widgetId, kept, pick),
    ownerLabel,
    periodLabel,
    path: `/dashboard/${dashboardId}`,
    repPage,
    clock: clockFor(widget),
  });
}
