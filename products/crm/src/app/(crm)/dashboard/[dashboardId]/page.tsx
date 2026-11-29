import { Suspense } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { asc, isNull } from "drizzle-orm";
import { getTranslations } from "next-intl/server";
import { buttonClass } from "@brand/react/controls";
import { db } from "@/db/client";
import { pipelines, users } from "@/db/schema";
import { requireUser } from "@/lib/session";
import { builtinRenamed } from "@/modules/dashboards/builtins";
import { DashboardError } from "@/modules/dashboards/errors";
import { SALES_CYCLE } from "@/modules/dashboards/sales-cycle";
import { dashboardDefaults, getDashboard, type Dashboard } from "@/modules/dashboards/service";
import { filtersFromSearch, FILTER_PARAMS, MANY_PARAMS, tabOf, type UnparsedWidget, type Widget } from "@/modules/dashboards/spec";
import { FILTER_HINTS, resolveFilters, widgetHints, type RunContext } from "@/modules/dashboards/widgets";
import { leadSourceLabel } from "@/modules/leads/constants";
import { getSettings } from "@/modules/settings/registry";
import { picklistLooks } from "@/modules/settings/picklists";
import { builderCatalog } from "../builder-catalog";
import { DashboardGrid, type GridWidget } from "../dashboard-grid";
import { DashboardFilterBar } from "../filter-bar";
import { filterChoices } from "@/modules/dashboards/filter-choices";
import { DashboardSwitcherSlot } from "../switcher-slot";
import { dashboardUrl, WidgetSlot } from "../widget-body";
import { slotOptions } from "../slot-options";
import { skeletonFor } from "../widget-skeleton";
import { CopyDashboardButton, DashboardTitle } from "../dashboard-settings";
import { ResetDefaultButton, type DefaultItem } from "../default-menu";
import { ChartTips } from "../viz";
import { HeadBand } from "@brand/react/Frame";

export const dynamic = "force-dynamic";
export const metadata = { title: "Report" };

/** The URL's filters as they were sent, for the links that must keep them: a rep, a lead source or a country may repeat. */
function filterQuery(params: Record<string, string | string[] | undefined>): Record<string, string | string[]> {
  const out: Record<string, string | string[]> = {};
  for (const key of FILTER_PARAMS) {
    const value = params[key];
    const kept = MANY_PARAMS.has(key) ? value : Array.isArray(value) ? value[value.length - 1] : value;
    if (kept && kept.length > 0) out[key] = kept;
  }
  return out;
}

/**
 * A dashboard somebody built: its filters (the URL's, then its saved ones,
 * then this month for anyone), and its widgets in a twelve-column grid, each
 * counted on its own behind a skeleton. `?edit=1` is the owner's edit mode.
 */
export default async function DashboardViewPage({
  params,
  searchParams,
}: {
  params: Promise<{ dashboardId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const user = await requireUser();
  const viewer = { id: user.id, role: user.role };
  const { dashboardId } = await params;
  const query = await searchParams;
  let dashboard: Dashboard;
  try {
    dashboard = await getDashboard(db, dashboardId, viewer);
  } catch (err) {
    // Private to somebody else or gone: the same 404, so neither leaks which.
    if (err instanceof DashboardError) notFound();
    throw err;
  }
  const t = await getTranslations("dashboards");
  const tl = await getTranslations("leads");
  const editing = query.edit === "1" && dashboard.canEdit;
  // Template widgets createDashboardAction left out; titles are at most 80 characters, and a template has few.
  const dropped = editing ? [query.dropped ?? []].flat().slice(0, 24).map((title) => title.slice(0, 80)) : [];
  const settings = await getSettings(db);
  // The names an admin gave the options on Settings, Picklists (Corwin).
  const looks = await picklistLooks(db);
  const filters = { ...dashboard.filters, ...filtersFromSearch(query) };
  const now = new Date();
  const resolved = resolveFilters(filters, { userId: user.id, now, fiscalYearStartMonth: settings.fiscalYearStartMonth });
  const ctx: RunContext = { db, userId: user.id, resolved, now, cache: new Map() };

  const [people, catalog, pipelineRows, defaults, choices] = await Promise.all([
    db.select({ id: users.id, name: users.name }).from(users).where(isNull(users.disabledAt)).orderBy(asc(users.name)),
    builderCatalog(db, settings),
    db.select({ slug: pipelines.slug, name: pipelines.name }).from(pipelines).where(isNull(pipelines.archivedAt)).orderBy(asc(pipelines.position)),
    dashboardDefaults(db, viewer),
    filterChoices(db),
  ]);
  const shipped = dashboard.id === SALES_CYCLE;
  const isMyDefault = defaults.mine === dashboard.id;
  const isOrgDefault = defaults.everyone === dashboard.id;
  // Everyone's default is an admin's choice, and only of a dashboard everyone can see.
  // The Sales cycle one can be everyone's (migration 0166) but not one person's own.
  const defaultItems: DefaultItem[] = shipped
    ? [
        ...(defaults.mine ? (["clearMine"] as const) : []),
        ...(viewer.role === "admin" ? [isOrgDefault ? ("clearEveryone" as const) : ("setEveryone" as const)] : []),
      ]
    : [
        isMyDefault ? "clearMine" : "setMine",
        ...(viewer.role === "admin" && (dashboard.visibility === "org" || isOrgDefault)
          ? [isOrgDefault ? ("clearEveryone" as const) : ("setEveryone" as const)]
          : []),
      ];
  // With tabs, only the open tab's widgets are counted (Corwin).
  const askedTab = [query.tab].flat()[0] ?? null;
  const openTab = tabOf(dashboard.tabs, askedTab);
  const onOpenTab = (widget: (typeof dashboard.widgets)[number]) => tabOf(dashboard.tabs, widget.tab) === openTab;
  // A click-through keeps the filters, and the tab to come back to.
  const kept = { ...filterQuery(query), ...(openTab ? { tab: openTab } : {}) };
  const optionsFor = await slotOptions({
    dashboardId: dashboard.id,
    filters,
    resolved,
    now,
    kept,
    repPage: Number(query.repPage) || 1,
    ownerName: people.find((p) => p.id === resolved.ownerId)?.name,
  });

  const widgets = dashboard.widgets.map((widget, i): GridWidget => ({
    id: widget.id ?? `wdg_unnamed_${i}`,
    title: widget.title,
    w: widget.w,
    editable: widget.kind !== "unparsed",
    // A Sales cycle panel and a standup number draw the widget's own title.
    renamed: builtinRenamed(widget),
    raw: (widget.kind === "unparsed" ? widget.raw : widget) as Record<string, unknown>,
  }));
  const bodies = Object.fromEntries(
    dashboard.widgets.flatMap((widget, i) => (onOpenTab(widget) ? [[widget, i] as const] : [])).map(([widget, i]) => [
      widgets[i]!.id,
      <Suspense key={widgets[i]!.id} fallback={skeletonFor(widget)}>
        <WidgetSlot widget={widget} ctx={ctx} {...optionsFor(widget, widgets[i]!.id)} />
      </Suspense>,
    ]),
  );
  // The clock is in each widget's head; what is left to say above it is a filter it does not follow.
  const hints = Object.fromEntries(
    dashboard.widgets.map((widget, i) => [
      widgets[i]!.id,
      widget.kind === "unparsed" ? [] : widgetHints(widget, resolved).filter((hint) => FILTER_HINTS.includes(hint)),
    ]),
  );
  const subtitle = [
    dashboard.isTemplate ? t("isTemplate") : null,
    dashboard.mine ? t(`visibility.${dashboard.visibility}`) : t("sharedBy", { name: dashboard.ownerName ?? t("someone") }),
    isMyDefault ? t("isMyDefault") : null,
    isOrgDefault ? t("isOrgDefault") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  return (
    <ChartTips className="mx-auto w-full max-w-[1360px] space-y-5">
      {/* The title renames in place (DashboardTitle draws the PageHeader), so the band wraps it. */}
      <HeadBand composition="overview">
        {/* Its ⋯ holds what the edit bar's Settings used to: no Edit needed (Corwin). */}
        <DashboardTitle
          // A new title for each saved name, so a rename elsewhere (the switcher) shows here.
          key={dashboard.name}
          dashboardId={dashboard.id}
          values={{
            name: dashboard.name,
            version: dashboard.version,
            visibility: dashboard.visibility,
            template: dashboard.isTemplate,
            canEdit: dashboard.canEdit,
            canDelete: dashboard.canDelete,
            canPublish: viewer.role === "admin",
            defaults: defaultItems,
            editing,
          }}
          description={subtitle}
          actions={
            <>
            <DashboardSwitcherSlot current={dashboard.id} currentName={dashboard.name} viewer={viewer} />
            {/* Their own default differs from the team's: one click goes back (Corwin). */}
            {isMyDefault && !isOrgDefault ? <ResetDefaultButton /> : null}
            {/* In edit mode Done and Cancel are on the edit bar. */}
            {dashboard.canEdit ? (
              editing ? null : (
                <Link href={dashboardUrl(dashboard.id, kept, true)} className={buttonClass({ variant: "secondary" })}>
                  {t("edit")}
                </Link>
              )
            ) : (
              <CopyDashboardButton dashboardId={dashboard.id} />
            )}
            </>
          }
        />
      </HeadBand>
      {dropped.length > 0 ? (
        <p role="status" className="rounded-xl border border-border border-l-2 border-l-[var(--fx-warn)] bg-[var(--fx-surface)] px-4 py-3 text-sm">
          {t("droppedFromTemplate", { titles: dropped.join(", ") })}
        </p>
      ) : null}
      <DashboardFilterBar
        path={`/dashboard/${dashboard.id}`}
        editing={editing}
        filters={filters}
        people={people}
        leadSources={settings.leadSources.map((s) => ({ value: s, label: leadSourceLabel(s, settings.leadSources, tl, looks) ?? s }))}
        pipelines={pipelineRows}
        currencies={settings.currencies}
        campaigns={choices.campaigns}
        industries={choices.industries}
        window={resolved.window}
        previous={resolved.previous}
        now={now}
      />
      <DashboardGrid
        dashboardId={dashboard.id}
        version={dashboard.version}
        editing={editing}
        widgets={widgets}
        tabs={dashboard.tabs}
        tab={askedTab}
        bodies={bodies}
        hints={hints}
        catalog={catalog}
        filters={filters}
        kept={kept}
        doneHref={dashboardUrl(dashboard.id, kept)}
        // An admin's "Save for" on Done, where this dashboard opens by default and could for everyone (Corwin).
        defaultFor={viewer.role === "admin" && !shipped && dashboard.visibility === "org" && (isMyDefault || isOrgDefault) ? (isOrgDefault ? "everyone" : "me") : null}
        name={dashboard.name}
      />
    </ChartTips>
  );
}
