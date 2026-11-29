"use server";

import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { actionError } from "@codefox/shared/http/action";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { DashboardError } from "@/modules/dashboards/errors";
import {
  createDashboard,
  deleteDashboard,
  getDashboard,
  setDefaultDashboard,
  updateDashboard,
  type DefaultScope,
} from "@/modules/dashboards/service";
import { dashboardFiltersSchema, issuesText, widgetSchema } from "@/modules/dashboards/spec";
import { resolveFilters, runWidget } from "@/modules/dashboards/widgets";
import { getSettings } from "@/modules/settings/registry";
import { eq } from "drizzle-orm";
import { users } from "@/db/schema";
import { builtinRenamed } from "@/modules/dashboards/builtins";
import { slotOptions } from "./slot-options";
import { WidgetBody } from "./widget-body";

/**
 * The dashboard pages' writes. Each acts as the signed-in person through the
 * dashboards service, which decides what they may change, and writes the audit
 * row in the same transaction. None of them revalidates: a layout change is
 * already on the screen, and re-running every widget for it would cost what
 * the whole page costs.
 */

export type DashboardActionState = { ok?: boolean; error?: string; version?: number };

const viewerOf = async () => {
  const user = await requireUser();
  return { id: user.id, role: user.role };
};

/** New dashboard: blank with a name, from a template, or a copy. Opens it in edit mode, naming what was left out. */
export async function createDashboardAction(_prev: DashboardActionState, form: FormData): Promise<DashboardActionState> {
  const viewer = await viewerOf();
  const from = String(form.get("from") ?? "");
  const name = String(form.get("name") ?? "").trim();
  let id: string;
  let dropped: string[];
  try {
    ({ id, dropped } = await db.transaction((tx) =>
      createDashboard(tx, viewer, {
        ...(name ? { name } : {}),
        ...(from.startsWith("template:") ? { template: from.slice("template:".length) } : {}),
        ...(from.startsWith("copy:") ? { copyOf: from.slice("copy:".length) } : {}),
      }),
    ));
  } catch (err) {
    return actionError(err, "The dashboard could not be created.");
  }
  // The template widgets this instance cannot show go along, so the page names them.
  const search = new URLSearchParams({ edit: "1" });
  for (const title of dropped) search.append("dropped", title);
  redirect(`/dashboard/${id}?${search.toString()}`);
}

/**
 * Save part of a dashboard against the version it was opened at: the widget
 * list after a move, a resize or a removal; the tabs with it; the name, who
 * sees it, or the filters. Answers the new version, which the next save is chained on.
 */
export async function saveDashboardAction(
  dashboardId: string,
  input: { version: number; name?: string; visibility?: string; filters?: unknown; tabs?: unknown[]; widgets?: unknown[] },
): Promise<DashboardActionState> {
  const viewer = await viewerOf();
  try {
    const { version } = await db.transaction((tx) => updateDashboard(tx, viewer, dashboardId, input));
    return { ok: true, version };
  } catch (err) {
    return actionError(err, "The dashboard could not be saved.");
  }
}

/**
 * Rename from the dashboard's ⋯ or the switcher's row (Corwin), where no
 * version is to hand: the name is changed on the version it is at now, since a
 * name can never conflict with a layout change.
 */
export async function renameDashboardAction(dashboardId: string, name: string): Promise<DashboardActionState> {
  const viewer = await viewerOf();
  try {
    const { version } = await db.transaction(async (tx) => {
      const { version: at } = await getDashboard(tx, dashboardId, viewer);
      return updateDashboard(tx, viewer, dashboardId, { version: at, name });
    });
    return { ok: true, version };
  } catch (err) {
    return actionError(err, "The report could not be renamed.");
  }
}

/** Delete; where to go next is the caller's (the switcher deletes reports that are not open). */
export async function deleteDashboardAction(dashboardId: string): Promise<DashboardActionState> {
  const viewer = await viewerOf();
  try {
    await db.transaction((tx) => deleteDashboard(tx, viewer, dashboardId));
    return { ok: true };
  } catch (err) {
    return actionError(err, "The dashboard could not be deleted.");
  }
}

/**
 * Save as template (Day 3, REP-02): a copy of the dashboard as one of the
 * team's templates, which New dashboard's Start from then offers. An admin's
 * is the whole team's; anyone else's is their own, as for any dashboard.
 */
export async function saveAsTemplateAction(dashboardId: string): Promise<DashboardActionState> {
  const viewer = await viewerOf();
  try {
    await db.transaction((tx) =>
      createDashboard(tx, viewer, { copyOf: dashboardId, asTemplate: true, visibility: viewer.role === "admin" ? "org" : "private" }),
    );
    return { ok: true };
  } catch (err) {
    return actionError(err, "The template could not be saved.");
  }
}

/**
 * Choose what /dashboard opens, for the signed-in person or (an admin) for
 * everyone; "overview" goes back to the built-in. The service refuses a member
 * scope everyone in a sentence the menu shows.
 */
export async function setDefaultDashboardAction(dashboardId: string, scope: DefaultScope): Promise<DashboardActionState> {
  const viewer = await viewerOf();
  try {
    await db.transaction((tx) => setDefaultDashboard(tx, viewer, { dashboardId, scope }));
    return { ok: true };
  } catch (err) {
    return actionError(err, "The default dashboard could not be saved.");
  }
}

/**
 * One widget, run and drawn: the builder's live preview of the widget as it
 * stands in the dialog, and a card the grid draws alone in edit mode (added,
 * duplicated, changed or renamed: Corwin, nothing else on the page is
 * counted again). With the dashboard's filters as the page has them, and on a
 * dashboard with the page's own clock, period and click-through (`kept`, the
 * URL's filters and tab, which a card in the grid sends and the builder's
 * preview does not, having no records to open), so the body is exactly what
 * the grid will show.
 * `renamed` says a builtin shows the name it was given above its own heading.
 */
export async function previewWidgetAction(
  dashboardId: string | null,
  widget: unknown,
  filters: unknown,
  kept?: Record<string, string | string[]>,
): Promise<{ body?: ReactNode; renamed?: boolean; error?: string }> {
  const viewer = await viewerOf();
  const parsed = widgetSchema.safeParse(widget);
  if (!parsed.success) return { error: issuesText(parsed.error, "widget") };
  try {
    // The Overview's preview (no dashboard) counts under the filters it sends alone.
    const saved = dashboardId ? (await getDashboard(db, dashboardId, viewer)).filters : {};
    const override = dashboardFiltersSchema.safeParse(filters ?? {});
    const now = new Date();
    const { fiscalYearStartMonth } = await getSettings(db);
    const resolved = resolveFilters(
      { ...saved, ...(override.success ? override.data : {}) },
      { userId: viewer.id, now, fiscalYearStartMonth },
    );
    const output = await runWidget(parsed.data, { db, userId: viewer.id, resolved, now, cache: new Map() });
    // The Overview's preview draws the widget alone; a dashboard's, as its page does.
    const options = dashboardId
      ? (await slotOptions({
          dashboardId,
          filters: { ...saved, ...(override.success ? override.data : {}) },
          resolved,
          now,
          kept: kept ?? {},
          repPage: 1,
          ownerName: resolved.ownerId
            ? (await db.select({ name: users.name }).from(users).where(eq(users.id, resolved.ownerId)).limit(1))[0]?.name
            : undefined,
        }))(parsed.data, parsed.data.id ?? "wdg_0")
      : {};
    if (!kept) delete options.recordsHref;
    return { body: <WidgetBody output={output} widget={parsed.data} {...options} />, renamed: builtinRenamed(parsed.data) };
  } catch (err) {
    if (err instanceof DashboardError) return { error: err.message };
    return actionError(err, "The preview could not be drawn.");
  }
}

