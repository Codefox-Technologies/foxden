import { sql } from "drizzle-orm";
import { isSystem, type Actor } from "@/lib/access/actor";
import { loadAccessScope } from "@/lib/access/boards";
import { capabilitiesOf, requireCapability } from "@/lib/access/capabilities";
import { DomainError, notFound } from "@/lib/core/errors";
import { newId, isUuid } from "@/lib/ids";
import { one, rows, toDate, type Tx } from "@/lib/db/tx";
import type { Id } from "@/lib/core/types";
import { mayOverrideViewLock } from "@/lib/core/views/commands";
import { evaluateWidget, type ContextCache } from "./evaluate";
import { boardsOf, invalid, MAX_DASHBOARD_BOARDS, MAX_WIDGETS, validateWidget, type StoredDefinition } from "./model";
import { defaultWidth, type Dashboard, type DashboardData, type DashboardVisibility, type Widget, type WidgetDefinition, type WidgetKind } from "./types";

/**
 * A dashboard is `personal` (only the owner opens it: not_found to everyone else, admins included) or
 * `workspace` (every member may open it). Only the owner edits the widgets; a SHARED one may be unshared
 * or archived by its owner or an admin, so one left by someone who is gone is never stuck. What its
 * widgets show is computed for whoever is looking: sharing shares the layout, never the owner's data.
 */

const VISIBILITIES: readonly DashboardVisibility[] = ["personal", "workspace"];

interface DashboardRow {
  id: Id; workspace_id: Id; owner_id: Id; owner_name: string; name: string; visibility: DashboardVisibility;
  archived_at: unknown; updated_at: unknown;
}

function requireDashboards(actor: Actor): void {
  if (isSystem(actor)) throw new DomainError("forbidden", "Dashboards belong to people.");
  requireCapability(actor, "records.read");
}

/** Members see workspace dashboards; guests and agents only their own. */
const seesShared = (actor: Actor) => actor.principal.kind === "member";

function canOpen(actor: Actor, d: DashboardRow): boolean {
  if (d.workspace_id !== actor.principal.workspaceId || d.archived_at) return false;
  if (!capabilitiesOf(actor).has("records.read")) return false;
  return d.owner_id === actor.principal.id || (d.visibility === "workspace" && seesShared(actor));
}

async function loadRow(tx: Tx, id: string, lock = false): Promise<DashboardRow | undefined> {
  if (!isUuid(id)) return undefined;
  return one<DashboardRow>(tx, sql`
    SELECT d.*, p.name AS owner_name FROM dashboard d JOIN principal p ON p.id = d.owner_id
    WHERE d.id = ${id} ${lock ? sql`FOR NO KEY UPDATE OF d` : sql``}`);
}

/** A dashboard the actor may open, else not_found. */
async function openable(tx: Tx, actor: Actor, id: string, lock = false): Promise<DashboardRow> {
  const d = await loadRow(tx, id, lock);
  if (!d || !canOpen(actor, d)) throw notFound("dashboard");
  return d;
}

/** The owner, or an admin for a shared dashboard. */
async function manageable(tx: Tx, actor: Actor, id: string): Promise<DashboardRow> {
  requireDashboards(actor);
  const d = await openable(tx, actor, id, true);
  if (d.owner_id === actor.principal.id) return d;
  if (d.visibility === "workspace" && mayOverrideViewLock(actor, { ownerId: d.owner_id })) return d;
  throw new DomainError("forbidden", "Only the dashboard's owner (or a manager, for a shared one) can change it.");
}

/** not_found if they can't open it, forbidden if they only view it. */
async function owned(tx: Tx, actor: Actor, id: string): Promise<DashboardRow> {
  requireDashboards(actor);
  const d = await openable(tx, actor, id, true);
  if (d.owner_id !== actor.principal.id) throw new DomainError("forbidden", "Only the dashboard's owner can change it.");
  return d;
}

function present(actor: Actor, d: DashboardRow): Dashboard {
  return {
    id: d.id, name: d.name, visibility: d.visibility, ownerId: d.owner_id, ownerName: d.owner_name,
    mine: d.owner_id === actor.principal.id, updatedAt: toDate(d.updated_at)!.toISOString(),
    canManage: d.owner_id === actor.principal.id || (d.visibility === "workspace" && mayOverrideViewLock(actor, { ownerId: d.owner_id })),
  };
}

function nameOf(raw: unknown, what = "dashboard"): string {
  const name = typeof raw === "string" ? raw.trim() : "";
  if (!name || name.length > 200) throw invalid(`A ${what} needs a name (up to 200 characters).`);
  return name;
}

function visibilityOf(actor: Actor, raw: unknown): DashboardVisibility {
  const v = (raw ?? "personal") as DashboardVisibility;
  if (!VISIBILITIES.includes(v)) throw invalid("A dashboard is personal or shared with the workspace.");
  if (v === "workspace" && !seesShared(actor)) throw new DomainError("forbidden", "Only workspace members can share a dashboard.");
  return v;
}

export async function createDashboard(tx: Tx, actor: Actor, input: { name: unknown; visibility?: unknown }): Promise<Dashboard> {
  requireDashboards(actor);
  const name = nameOf(input.name);
  const visibility = visibilityOf(actor, input.visibility);
  const id = newId();
  await tx.execute(sql`
    INSERT INTO dashboard (id, workspace_id, owner_id, name, visibility)
    VALUES (${id}, ${actor.principal.workspaceId}, ${actor.principal.id}, ${name}, ${visibility})`);
  return present(actor, (await loadRow(tx, id))!);
}

export async function updateDashboard(tx: Tx, actor: Actor, input: { id: string; name?: unknown; visibility?: unknown }): Promise<Dashboard> {
  const d = await manageable(tx, actor, input.id);
  // The name and the widgets stay the owner's.
  if (d.owner_id !== actor.principal.id && (input.name !== undefined || input.visibility !== "personal"))
    throw new DomainError("forbidden", "Only the dashboard's owner can change it; a manager can only unshare or archive it.");
  const name = input.name === undefined ? d.name : nameOf(input.name);
  const visibility = input.visibility === undefined ? d.visibility : d.owner_id === actor.principal.id ? visibilityOf(actor, input.visibility) : "personal";
  await tx.execute(sql`UPDATE dashboard SET name = ${name}, visibility = ${visibility}, updated_at = now() WHERE id = ${d.id}`);
  return present(actor, (await loadRow(tx, d.id))!);
}

export async function archiveDashboard(tx: Tx, actor: Actor, id: string): Promise<void> {
  const d = await manageable(tx, actor, id);
  await tx.execute(sql`UPDATE dashboard SET archived_at = now(), updated_at = now() WHERE id = ${d.id}`);
}

/** The shared ones for members only. */
export async function listDashboards(tx: Tx, actor: Actor): Promise<Dashboard[]> {
  requireDashboards(actor);
  const r = await rows<DashboardRow>(tx, sql`
    SELECT d.*, p.name AS owner_name FROM dashboard d JOIN principal p ON p.id = d.owner_id
    WHERE d.workspace_id = ${actor.principal.workspaceId} AND d.archived_at IS NULL
      AND (d.owner_id = ${actor.principal.id} ${seesShared(actor) ? sql`OR d.visibility = 'workspace'` : sql``})
    ORDER BY (d.owner_id = ${actor.principal.id}) DESC, lower(d.name), d.id`);
  return r.map((d) => present(actor, d));
}

interface WidgetRow { id: Id; kind: WidgetKind; title: string; position: number; definition: StoredDefinition }

/**
 * Only the owner gets the definition, without boards they can no longer read. Anyone else gets none: a
 * shared widget's board list could name a board they can't read.
 */
function presentWidget(w: WidgetRow, owner: boolean, readable: (id: Id) => boolean): Widget {
  let definition: WidgetDefinition | null = null;
  if (owner) {
    const { compiled: _c, ...source } = w.definition.source;
    definition = { ...w.definition, source: { ...source, boardIds: source.boardIds.filter(readable) } } as WidgetDefinition;
  }
  return { id: w.id, kind: w.kind, title: w.title, position: Number(w.position), definition, width: w.definition.width ?? defaultWidth(w.kind) };
}

export interface WidgetInput { dashboardId: string; kind: WidgetKind; title: unknown; definition: unknown; position?: number }

export async function addWidget(tx: Tx, actor: Actor, input: WidgetInput): Promise<Widget> {
  const d = await owned(tx, actor, input.dashboardId);
  const title = nameOf(input.title, "widget");
  const scope = await loadAccessScope(tx, actor);
  const definition = await validateWidget(tx, scope, input.kind, input.definition);
  const count = Number((await one<{ n: string }>(tx, sql`SELECT count(*)::text AS n FROM dashboard_widget WHERE dashboard_id = ${d.id}`))!.n);
  if (count >= MAX_WIDGETS) throw invalid(`A dashboard holds at most ${MAX_WIDGETS} widgets.`);
  await checkBoardBudget(tx, d.id, null, boardsOf(definition));
  const position = input.position ?? Number((await one<{ p: number }>(tx, sql`
    SELECT COALESCE(max(position) + 1, 0)::int AS p FROM dashboard_widget WHERE dashboard_id = ${d.id}`))!.p);
  const row = await one<WidgetRow>(tx, sql`
    INSERT INTO dashboard_widget (id, dashboard_id, kind, title, position, definition)
    VALUES (${newId()}, ${d.id}, ${input.kind}, ${title}, ${position}, ${JSON.stringify(definition)}::jsonb)
    RETURNING id, kind, title, position, definition`);
  await tx.execute(sql`UPDATE dashboard SET updated_at = now() WHERE id = ${d.id}`);
  return presentWidget(row!, true, (id) => scope.grants.has(id));
}

export async function updateWidget(tx: Tx, actor: Actor, input: { dashboardId: string; widgetId: string; title?: unknown; definition?: unknown; position?: number }): Promise<Widget> {
  const d = await owned(tx, actor, input.dashboardId);
  const cur = isUuid(input.widgetId) ? await one<WidgetRow>(tx, sql`
    SELECT id, kind, title, position, definition FROM dashboard_widget WHERE id = ${input.widgetId} AND dashboard_id = ${d.id} FOR NO KEY UPDATE`) : undefined;
  if (!cur) throw notFound("widget");
  const scope = await loadAccessScope(tx, actor);
  const title = input.title === undefined ? cur.title : nameOf(input.title, "widget");
  const definition = input.definition === undefined ? cur.definition : await validateWidget(tx, scope, cur.kind, input.definition);
  if (input.definition !== undefined) await checkBoardBudget(tx, d.id, cur.id, boardsOf(definition));
  const position = input.position ?? cur.position;
  if (!Number.isInteger(position) || position < 0) throw invalid("A position is a whole number.");
  const row = await one<WidgetRow>(tx, sql`
    UPDATE dashboard_widget SET title = ${title}, definition = ${JSON.stringify(definition)}::jsonb, position = ${position}, updated_at = now()
    WHERE id = ${cur.id} RETURNING id, kind, title, position, definition`);
  await tx.execute(sql`UPDATE dashboard SET updated_at = now() WHERE id = ${d.id}`);
  return presentWidget(row!, true, (id) => scope.grants.has(id));
}

/** Every viewer pays for every board of every widget on a load, so the sum is capped. */
async function checkBoardBudget(tx: Tx, dashboardId: Id, except: Id | null, adding: number): Promise<void> {
  const r = await one<{ n: string }>(tx, sql`
    SELECT COALESCE(sum(jsonb_array_length(definition->'source'->'boardIds')), 0)::text AS n FROM dashboard_widget
    WHERE dashboard_id = ${dashboardId} ${except ? sql`AND id <> ${except}` : sql``}`);
  if (Number(r!.n) + adding > MAX_DASHBOARD_BOARDS)
    throw invalid(`A dashboard's widgets cover at most ${MAX_DASHBOARD_BOARDS} boards between them.`);
}

/** Every widget's queries run under it. */
export const DASHBOARD_TIMEOUT_MS = 10_000;

export async function removeWidget(tx: Tx, actor: Actor, input: { dashboardId: string; widgetId: string }): Promise<void> {
  const d = await owned(tx, actor, input.dashboardId);
  const r = isUuid(input.widgetId) ? await one(tx, sql`DELETE FROM dashboard_widget WHERE id = ${input.widgetId} AND dashboard_id = ${d.id} RETURNING id`) : undefined;
  if (!r) throw notFound("widget");
  await tx.execute(sql`UPDATE dashboard SET updated_at = now() WHERE id = ${d.id}`);
}

/** Definitions for the owner only. Nothing is computed. */
export async function listDashboardLayouts(tx: Tx, actor: Actor): Promise<Array<Dashboard & { key: string | null; widgets: Widget[] }>> {
  const list = await listDashboards(tx, actor);
  if (!list.length) return [];
  const scope = await loadAccessScope(tx, actor);
  const ids = sql`ARRAY[${sql.join(list.map((d) => sql`${d.id}`), sql`, `)}]::uuid[]`;
  const keys = new Map((await rows<{ id: Id; key: string | null }>(tx, sql`SELECT id, key FROM dashboard WHERE id = ANY(${ids})`)).map((r) => [r.id, r.key]));
  const ws = await rows<WidgetRow & { dashboard_id: Id }>(tx, sql`
    SELECT dashboard_id, id, kind, title, position, definition FROM dashboard_widget WHERE dashboard_id = ANY(${ids}) ORDER BY position, id`);
  return list.map((d) => ({
    ...d, key: keys.get(d.id) ?? null,
    widgets: ws.filter((w) => w.dashboard_id === d.id).map(({ dashboard_id: _d, ...w }) => presentWidget(w, d.mine, (b) => scope.grants.has(b))),
  }));
}

/**
 * Computed for `actor`, never for the owner. Run inside `withReadSnapshot` so every widget reads one
 * snapshot.
 */
export async function loadDashboard(tx: Tx, actor: Actor, id: string): Promise<DashboardData> {
  requireDashboards(actor);
  const d = await openable(tx, actor, id);
  const scope = await loadAccessScope(tx, actor);
  const ws = await rows<WidgetRow>(tx, sql`
    SELECT id, kind, title, position, definition FROM dashboard_widget WHERE dashboard_id = ${d.id} ORDER BY position, id`);
  const mine = d.owner_id === actor.principal.id;
  const widgets: DashboardData["widgets"] = [];
  const cache: ContextCache = new Map();
  const [{ was }] = await rows<{ was: string }>(tx, sql`SELECT current_setting('statement_timeout') AS was`);
  await tx.execute(sql`SELECT set_config('statement_timeout', ${String(DASHBOARD_TIMEOUT_MS)}, true)`);
  for (const w of ws)
    widgets.push({ widget: presentWidget(w, mine, (b) => scope.grants.has(b)), result: await evaluateWidget(tx, actor, scope, w.kind, w.definition, cache) });
  await tx.execute(sql`SELECT set_config('statement_timeout', ${was}, true)`);
  return { dashboard: present(actor, d), widgets };
}
