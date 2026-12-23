"use server";

import { z } from "zod/v3";
import { requirePageActor } from "@/lib/auth/page";
import { withCommandTx, withReadSnapshot } from "@/lib/db/tx";
import { loadAccessScope } from "@/lib/access/boards";
import { visibleDefs } from "@/lib/access/decision";
import { loadTypeDefs } from "@/lib/core/defs";
import { notFound } from "@/lib/core/errors";
import type { ObjectTypeDef } from "@/lib/core/types";
import { peopleDirectory, type Person } from "@/lib/ui/directory";
import { addWidget, archiveDashboard, createDashboard, removeWidget, updateDashboard, updateWidget } from "@/lib/dashboards/commands";
import { WIDGET_KINDS, type Dashboard, type Widget } from "@/lib/dashboards/types";
import { toUiError, type UiState } from "@/lib/ui/run";

/**
 * Each action resolves its actor from the session; the commands do the real validation and the not_found /
 * forbidden rules.
 */
const ID = z.string().uuid();
const BAD = { error: "That request wasn't understood." } as const;

async function run<T>(fn: (actor: Awaited<ReturnType<typeof requirePageActor>>) => Promise<T>): Promise<UiState<T>> {
  const actor = await requirePageActor();
  try {
    return { ok: true, data: await fn(actor) };
  } catch (e) {
    return toUiError(e);
  }
}

export async function createDashboardAction(input: unknown): Promise<UiState<Dashboard>> {
  const p = z.object({ name: z.string().max(200), visibility: z.enum(["personal", "workspace"]) }).safeParse(input);
  if (!p.success) return BAD;
  return run((actor) => withCommandTx((tx) => createDashboard(tx, actor, p.data)));
}

export async function updateDashboardAction(input: unknown): Promise<UiState<Dashboard>> {
  const p = z.object({ id: ID, name: z.string().max(200).optional(), visibility: z.enum(["personal", "workspace"]).optional() }).safeParse(input);
  if (!p.success) return BAD;
  return run((actor) => withCommandTx((tx) => updateDashboard(tx, actor, p.data)));
}

export async function archiveDashboardAction(id: unknown): Promise<UiState<null>> {
  const p = ID.safeParse(id);
  if (!p.success) return BAD;
  return run(async (actor) => { await withCommandTx((tx) => archiveDashboard(tx, actor, p.data)); return null; });
}

export async function addWidgetAction(input: unknown): Promise<UiState<Widget>> {
  const p = z.object({
    dashboardId: ID, kind: z.enum(WIDGET_KINDS as [string, ...string[]]), title: z.string().max(200),
    definition: z.record(z.string(), z.unknown()),
    /** The end of the page when absent. */
    position: z.number().int().min(0).optional(),
  }).safeParse(input);
  if (!p.success) return BAD;
  const d = p.data;
  return run((actor) => withCommandTx((tx) => addWidget(tx, actor, { ...d, kind: d.kind as Widget["kind"] })));
}

export async function renameWidgetAction(input: unknown): Promise<UiState<Widget>> {
  const p = z.object({ dashboardId: ID, widgetId: ID, title: z.string().max(200) }).safeParse(input);
  if (!p.success) return BAD;
  return run((actor) => withCommandTx((tx) => updateWidget(tx, actor, p.data)));
}

export async function editWidgetAction(input: unknown): Promise<UiState<Widget>> {
  const p = z.object({ dashboardId: ID, widgetId: ID, title: z.string().max(200), definition: z.record(z.string(), z.unknown()) }).safeParse(input);
  if (!p.success) return BAD;
  return run((actor) => withCommandTx((tx) => updateWidget(tx, actor, p.data)));
}

/** Fields as this reader sees them, hidden ones left out. A board they can't read is not_found. */
export async function widgetFilterContextAction(input: unknown): Promise<UiState<{ defs: ObjectTypeDef; people: Person[]; board: string }>> {
  const p = z.object({ boardId: ID }).safeParse(input);
  if (!p.success) return BAD;
  return run((actor) => withReadSnapshot(async (tx) => {
    const scope = await loadAccessScope(tx, actor);
    const b = scope.boards.get(p.data.boardId);
    if (!b || !scope.grants.has(b.id) || b.archivedAt) throw notFound("board");
    return { defs: visibleDefs(scope, await loadTypeDefs(tx, b.objectTypeId)), people: await peopleDirectory(tx, actor), board: b.key };
  }));
}

export async function removeWidgetAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ dashboardId: ID, widgetId: ID }).safeParse(input);
  if (!p.success) return BAD;
  return run(async (actor) => { await withCommandTx((tx) => removeWidget(tx, actor, p.data)); return null; });
}

export async function reorderWidgetsAction(input: unknown): Promise<UiState<null>> {
  const p = z.object({ dashboardId: ID, order: z.array(ID).max(100) }).safeParse(input);
  if (!p.success) return BAD;
  const { dashboardId, order } = p.data;
  return run(async (actor) => {
    await withCommandTx(async (tx) => { for (const [position, widgetId] of order.entries()) await updateWidget(tx, actor, { dashboardId, widgetId, position }); });
    return null;
  });
}
