"use server";

import type { ReactNode } from "react";
import { db } from "@/db/client";
import { requireUser } from "@/lib/session";
import { actionError, type ActionState } from "@codefox/shared/http/action";
import { DashboardError } from "@/modules/dashboards/errors";
import { issuesText, widgetSchema } from "@/modules/dashboards/spec";
import { getSettings, SettingsError } from "@/modules/settings/registry";
import { isOverviewWidget, OVERVIEW_CARD_KEYS, parseOverviewCardConfigs } from "@/modules/settings/overview-cards";
import { setOverviewLayout, type OverviewLayoutInput } from "@/modules/settings/overview-layout";
import { builderCatalog } from "./dashboard/builder-catalog";
import type { BuilderCatalog } from "./dashboard/widget-builder";
import { overviewLoader, overviewOwnCard, overviewScope, overviewWidgetBody } from "./overview-cards-render";

/**
 * `scope: "everyone"` is an admin's, for the team's starting layout. Nothing is revalidated on purpose:
 * the page already shows what was saved, and an older copy asks for a fresh one itself (`renderedAt`).
 */
export async function saveOverviewLayoutAction(input: OverviewLayoutInput | OverviewLayoutInput[]): Promise<ActionState<{ at?: number }>> {
  const user = await requireUser();
  try {
    await db.transaction(async (tx) => {
      for (const one of Array.isArray(input) ? input : [input]) await setOverviewLayout(tx, user, one);
    });
  } catch (err) {
    return actionError(err, "Could not save that.");
  }
  // By this server's clock, so the page can tell an older copy of itself (Back) from a fresh one.
  return { ok: true, at: Date.now() };
}

export async function overviewCatalogAction(): Promise<BuilderCatalog> {
  await requireUser();
  return builderCatalog(db, await getSettings(db));
}

/** `query` is the page's person and dates. Only the card that changed is counted. */
export async function previewOverviewCardAction(
  slot: string,
  widget: unknown,
  query: Record<string, string | undefined>,
): Promise<{ body?: ReactNode; error?: string }> {
  const user = await requireUser();
  try {
    if (isOverviewWidget(slot)) {
      const { off, cards } = (widget ?? {}) as { off?: unknown; cards?: unknown };
      const layout = {
        off: Array.isArray(off) ? off.filter((k) => OVERVIEW_CARD_KEYS.includes(k)) : [],
        cards: parseOverviewCardConfigs(cards, (message) => { throw new SettingsError(message); }),
      };
      return { body: await overviewOwnCard(overviewLoader(user, query), slot, layout) };
    }
    const parsed = widgetSchema.safeParse(widget);
    if (!parsed.success) return { error: issuesText(parsed.error, "widget") };
    return { body: overviewWidgetBody(await overviewScope(user, query), parsed.data) };
  } catch (err) {
    if (err instanceof DashboardError || err instanceof SettingsError) return { error: err.message };
    return actionError(err, "The card could not be drawn.");
  }
}
