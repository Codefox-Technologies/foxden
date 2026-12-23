import { and, asc, eq, inArray, or, sql } from "drizzle-orm";
import { canView, visibleVisibilitiesFor, type Role, type Visibility } from "@codefox/shared/access";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { dashboards, users, type DashboardRow } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { checkReport } from "@/modules/reporting/aggregate";
import { ReportError } from "@/modules/reporting/errors";
import { getSettings, resolveLeadSource } from "@/modules/settings/registry";
import { DashboardError, notVisible } from "./errors";
import { SALES_CYCLE } from "./sales-cycle";
import {
  dashboardFiltersSchema,
  dashboardNameSchema,
  isVisibilityWord,
  issuesText,
  MAX_WIDGETS,
  nextWidgetId,
  parseFilters,
  parseTabs,
  parseWidgets,
  tabsSchema,
  widgetSchema,
  type DashboardFilters,
  type Tab,
  type UnparsedWidget,
  type Widget,
} from "./spec";
import { TEMPLATE_KEYS, templateByKey, templates } from "./templates";
import type { RecordNouns } from "@/modules/leads/noun";

/**
 * Anyone creates, changes and deletes their own; only admins publish one. Private is the owner's alone,
 * admins included; admins is the owner's and every admin's; org is everyone's. Only the owner edits or
 * changes the level, and an admin may delete one that was shared. The numbers inside stay team-wide.
 */

export interface Viewer {
  id: string;
  role: Role;
}

type Access = Pick<DashboardRow, "visibility" | "ownerId">;

function canSeeDashboard(row: Access, viewer: Viewer): boolean {
  // "private" is the column's default, so an unreadable level fails closed.
  return canView({ visibility: row.visibility, ownerId: row.ownerId }, { id: viewer.id, role: viewer.role }, "private");
}

export function canEditDashboard(row: Access, viewer: Viewer): boolean {
  return Boolean(row.ownerId) && row.ownerId === viewer.id;
}

export function canDeleteDashboard(row: Access, viewer: Viewer): boolean {
  return canEditDashboard(row, viewer) || (viewer.role === "admin" && row.visibility !== "private");
}

/** Publishing (admins or org) is an admin's; anyone may keep their own private. */
function canPublish(viewer: Viewer): boolean {
  return viewer.role === "admin";
}

const PUBLISH_REFUSAL =
  "Only managers publish a dashboard for others, so yours stays private. To share it, ask a manager to build or publish one for the team.";

interface DashboardSummary {
  id: string;
  name: string;
  visibility: Visibility;
  ownerId: string | null;
  ownerName: string | null;
  mine: boolean;
  updatedAt: Date;
}

export interface ListedDashboard extends DashboardSummary {
  isTemplate: boolean;
}

export interface Dashboard extends DashboardSummary {
  isTemplate: boolean;
  filters: DashboardFilters;
  /** In order; none is one page. Each widget's `tab` says where it sits (`tabOf`). */
  tabs: Tab[];
  widgets: Array<Widget | UnparsedWidget>;
  version: number;
  createdAt: Date;
  canEdit: boolean;
  canDelete: boolean;
}

const level = (value: string): Visibility => (isVisibilityWord(value) ? value : "private");

export async function listDashboards(db: DbOrTx, viewer: Viewer): Promise<ListedDashboard[]> {
  const rows = await db
    .select({ row: dashboards, ownerName: users.name })
    .from(dashboards)
    .leftJoin(users, eq(users.id, dashboards.ownerId))
    .where(or(inArray(dashboards.visibility, visibleVisibilitiesFor(viewer)), eq(dashboards.ownerId, viewer.id)))
    .orderBy(asc(sql`lower(${dashboards.name})`), asc(dashboards.createdAt));
  return rows
    .filter(({ row }) => canSeeDashboard(row, viewer))
    .map(({ row, ownerName }) => ({
      id: row.id,
      name: row.name,
      visibility: level(row.visibility),
      ownerId: row.ownerId,
      ownerName,
      mine: row.ownerId === viewer.id,
      updatedAt: row.updatedAt,
      isTemplate: row.isTemplate,
    }));
}

/**
 * The templates Fennec ships (`template`), then the dashboards saved as templates the viewer can see
 * (`copyOf`).
 */
export async function listDashboardTemplates(
  db: DbOrTx,
  viewer: Viewer,
): Promise<{ shipped: Array<{ key: string; name: string; description: string }>; team: Array<{ id: string; name: string; ownerName: string | null; visibility: Visibility; mine: boolean }> }> {
  return {
    shipped: templates(await getSettings(db)).map(({ key, name, description }) => ({ key, name, description })),
    team: (await listDashboards(db, viewer))
      .filter((d) => d.isTemplate)
      .map(({ id, name, ownerName, visibility, mine }) => ({ id, name, ownerName, visibility, mine })),
  };
}

const SALES_CYCLE_FIXED =
  "The Sales cycle dashboard is Fennec's own, so it cannot be changed or deleted: copy it (create_dashboard with template sales_cycle) and use the copy.";

async function visibleRow(db: DbOrTx, id: string, viewer: Viewer): Promise<DashboardRow> {
  if (id === SALES_CYCLE) throw new DashboardError(SALES_CYCLE_FIXED, "forbidden");
  const [row] = await db.select().from(dashboards).where(eq(dashboards.id, id)).limit(1);
  if (!row || !canSeeDashboard(row, viewer)) throw notVisible(id);
  return row;
}

/** Its template opened as a dashboard everyone sees and nobody owns; nothing is stored for it. */
function salesCycleDashboard(nouns: RecordNouns): Dashboard {
  const template = templateByKey(SALES_CYCLE, nouns)!;
  const now = new Date();
  return {
    id: SALES_CYCLE,
    name: template.name,
    visibility: "org",
    ownerId: null,
    ownerName: "Fennec",
    mine: false,
    isTemplate: false,
    updatedAt: now,
    createdAt: now,
    filters: template.filters,
    tabs: [],
    widgets: parseWidgets(template.widgets.map((w, i) => ({ id: `wdg_${i + 1}`, ...w }))),
    version: 1,
    canEdit: false,
    canDelete: false,
  };
}

export async function getDashboard(db: DbOrTx, id: string, viewer: Viewer): Promise<Dashboard> {
  if (id === SALES_CYCLE) return salesCycleDashboard(await getSettings(db));
  const row = await visibleRow(db, id, viewer);
  const [owner] = row.ownerId
    ? await db.select({ name: users.name }).from(users).where(eq(users.id, row.ownerId)).limit(1)
    : [];
  return {
    id: row.id,
    name: row.name,
    visibility: level(row.visibility),
    ownerId: row.ownerId,
    ownerName: owner?.name ?? null,
    mine: row.ownerId === viewer.id,
    isTemplate: row.isTemplate,
    updatedAt: row.updatedAt,
    createdAt: row.createdAt,
    filters: parseFilters(row.filters),
    tabs: parseTabs(row.tabs),
    widgets: parseWidgets(row.widgets),
    version: row.version,
    canEdit: canEditDashboard(row, viewer),
    canDelete: canDeleteDashboard(row, viewer),
  };
}

/** jsonb stores keys in its own order, so keys are sorted before two widgets are compared. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined);
    return `{${entries
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

const same = (a: unknown, b: unknown) => a !== undefined && canonical(a) === canonical(b);

/**
 * A widget that does not parse is refused, unless it is one already stored and sent back unchanged, so a
 * save never loses a widget that stopped parsing. A new or changed report widget is checked against this
 * instance (`checkReport`). A widget without an id is given the next one.
 */
export async function checkedWidgets(db: DbOrTx, input: unknown, stored: unknown[], viewer: Viewer): Promise<unknown[]> {
  if (!Array.isArray(input)) throw new DashboardError("widgets: send a list of widgets.");
  if (input.length > MAX_WIDGETS) {
    throw new DashboardError(`widgets: a dashboard holds at most ${MAX_WIDGETS} widgets (this one has ${input.length}).`);
  }
  const ids = input.map((w) => (w && typeof w === "object" ? (w as { id?: unknown }).id : undefined));
  const taken: string[] = [...ids, ...stored.map((w) => (w as { id?: unknown })?.id)].filter(
    (id): id is string => typeof id === "string",
  );
  const storedById = new Map(stored.map((w) => [(w as { id?: unknown })?.id, w]));
  const seen = new Set<string>();
  const out: unknown[] = [];
  for (const [i, raw] of input.entries()) {
    let item = raw;
    if (item && typeof item === "object" && (item as { id?: unknown }).id === undefined) {
      const id = nextWidgetId(taken);
      taken.push(id);
      item = { id, ...(item as object) };
    }
    const id = (item as { id?: unknown })?.id;
    if (typeof id === "string") {
      if (seen.has(id)) throw new DashboardError(`widgets.${i}.id: ${id} is used twice; every widget needs its own id.`);
      seen.add(id);
    }
    const kept = storedById.get(id);
    // Screens and get_dashboard hand back the parsed widget, which carries defaults the stored one may lack,
    // so either form sent back is the same widget.
    const keptParsed = kept === undefined ? undefined : widgetSchema.safeParse(kept);
    const unchanged = same(kept, item) || (keptParsed?.success === true && same(keptParsed.data, item));
    const parsed = widgetSchema.safeParse(item);
    if (!parsed.success) {
      if (unchanged) {
        out.push(item);
        continue;
      }
      throw new DashboardError(issuesText(parsed.error, `widgets.${i}`));
    }
    const widget = parsed.data;
    if (widget.kind === "report" && !unchanged) {
      try {
        await checkReport(db, widget.config.query, { userId: viewer.id });
      } catch (err) {
        if (err instanceof ReportError) throw new DashboardError(`widgets.${i}.config.query: ${err.message}`);
        throw err;
      }
    }
    out.push(widget);
  }
  return out;
}

/** A lead source must be on the workspace's list and is stored as its option. */
async function checkedFilters(db: DbOrTx, input: unknown): Promise<DashboardFilters> {
  const parsed = dashboardFiltersSchema.safeParse(input ?? {});
  if (!parsed.success) throw new DashboardError(issuesText(parsed.error, "filters"));
  const filters = parsed.data;
  if (filters.leadSource) {
    const options = await Promise.all([filters.leadSource].flat().map(async (source) => (await resolveLeadSource(db, source)) ?? source));
    filters.leadSource = options.length === 1 ? options[0]! : options;
  }
  return filters;
}

function checkedTabs(input: unknown): Tab[] {
  const parsed = tabsSchema.safeParse(input);
  if (!parsed.success) throw new DashboardError(issuesText(parsed.error, "tabs"));
  return parsed.data;
}

/** A widget whose tab is gone goes to the first one, which is where `tabOf` draws it anyway. */
function onKnownTabs(widgets: unknown[], tabs: Tab[]): unknown[] {
  const known = new Set(tabs.map((t) => t.id));
  return widgets.map((w) => {
    if (!w || typeof w !== "object" || !("tab" in w) || known.has(String((w as { tab: unknown }).tab))) return w;
    const { tab: _gone, ...rest } = w as Record<string, unknown>;
    return rest;
  });
}

function checkedName(input: unknown): string {
  const parsed = dashboardNameSchema.safeParse(input);
  if (!parsed.success) throw new DashboardError(`name: ${parsed.error.issues[0]?.message ?? "give the dashboard a name"}`);
  return parsed.data;
}

function checkedVisibility(input: unknown, viewer: Viewer): Visibility {
  if (input === undefined) return "private";
  if (!isVisibilityWord(input)) throw new DashboardError("visibility: send private, admins (managers only) or org.");
  if (input !== "private" && !canPublish(viewer)) throw new DashboardError(PUBLISH_REFUSAL, "forbidden");
  return input;
}

/** The whole row, so a delete can be put back by hand. */
const snapshot = (row: DashboardRow) => ({
  name: row.name,
  ownerId: row.ownerId,
  visibility: row.visibility,
  filters: row.filters,
  tabs: row.tabs,
  widgets: row.widgets,
  version: row.version,
  createdAt: row.createdAt.toISOString(),
});

interface CreateDashboardInput {
  name?: string;
  visibility?: string;
  /** Start from a template (`TEMPLATE_KEYS`). */
  template?: string;
  copyOf?: string;
  /** A template the team starts dashboards from, named as its source when copied. */
  asTemplate?: boolean;
  filters?: unknown;
  tabs?: unknown;
  widgets?: unknown;
}

export async function createDashboard(
  db: DbOrTx,
  viewer: Viewer,
  input: CreateDashboardInput,
): Promise<{ id: string; dropped: string[] }> {
  if (input.template !== undefined && input.copyOf !== undefined) {
    throw new DashboardError("Start from a template or from a copy, not both.");
  }
  const nouns = input.template !== undefined || input.copyOf === SALES_CYCLE ? await getSettings(db) : undefined;
  // A copy of the Sales cycle dashboard is its template, named like any other copy so the list never holds
  // two of one name.
  if (input.copyOf === SALES_CYCLE) {
    input = { ...input, copyOf: undefined, template: SALES_CYCLE, name: input.name ?? `Copy of ${templateByKey(SALES_CYCLE, nouns)!.name}` };
  }
  const visibility = checkedVisibility(input.visibility, viewer);
  let name: string;
  let filters: unknown = input.filters ?? {};
  let tabs: Tab[] = [];
  let widgets: unknown[] = [];
  /** A template's widgets this instance cannot show, by title. */
  const dropped: string[] = [];

  if (input.template !== undefined) {
    const template = templateByKey(input.template, nouns);
    if (!template) {
      throw new DashboardError(`template: no template “${input.template}”; send one of ${TEMPLATE_KEYS.join(", ")}.`);
    }
    name = input.name === undefined ? template.name : checkedName(input.name);
    if (input.filters === undefined) filters = template.filters;
    for (const draft of template.widgets) {
      if (draft.kind === "report") {
        try {
          await checkReport(db, draft.config.query, { userId: viewer.id });
        } catch (err) {
          // Calls on an instance with none, a field switched off: left out, and said.
          if (err instanceof ReportError && err.unavailable) {
            dropped.push(draft.title);
            continue;
          }
          throw err;
        }
      }
      widgets.push({ id: nextWidgetId(widgets.map((w) => (w as { id: string }).id)), ...draft });
    }
  } else if (input.copyOf !== undefined) {
    const source = await visibleRow(db, input.copyOf, viewer);
    name = input.name === undefined ? (input.asTemplate ? source.name : `Copy of ${source.name}`.slice(0, 80)) : checkedName(input.name);
    if (input.filters === undefined) filters = source.filters;
    // As stored, widgets that no longer parse included: a copy is the same dashboard.
    tabs = parseTabs(source.tabs);
    widgets = source.widgets;
  } else {
    name = checkedName(input.name);
    tabs = checkedTabs(input.tabs ?? []);
    widgets = onKnownTabs(await checkedWidgets(db, input.widgets ?? [], [], viewer), tabs);
  }

  const savedFilters = await checkedFilters(db, filters);
  const id = newId("dsh");
  const [row] = await db
    .insert(dashboards)
    .values({ id, name, ownerId: viewer.id, visibility, filters: savedFilters, tabs, widgets, updatedBy: viewer.id, isTemplate: input.asTemplate === true })
    .returning();
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "dashboard.created",
    entityType: "dashboard",
    entityId: id,
    after: {
      ...snapshot(row!),
      ...(input.template ? { template: input.template } : {}),
      ...(input.copyOf ? { copyOf: input.copyOf } : {}),
      ...(input.asTemplate ? { isTemplate: true } : {}),
    },
  });
  return { id, dropped };
}

interface UpdateDashboardInput {
  /** A save over a newer version is refused. */
  version: number;
  name?: string;
  visibility?: string;
  filters?: unknown;
  /** The whole tab list; a tab left out takes its widgets to the first tab. */
  tabs?: unknown;
  widgets?: unknown;
}

export async function updateDashboard(
  db: DbOrTx,
  viewer: Viewer,
  id: string,
  input: UpdateDashboardInput,
): Promise<{ version: number }> {
  const before = await visibleRow(db, id, viewer);
  if (!canEditDashboard(before, viewer)) {
    throw new DashboardError(
      input.visibility !== undefined
        ? "Only the dashboard's owner changes who sees it."
        : `Only the owner of ${before.name} changes it: copy it to make your own.`,
      "forbidden",
    );
  }
  const changes: Partial<Pick<DashboardRow, "name" | "visibility" | "filters" | "tabs" | "widgets">> = {};
  if (input.name !== undefined) changes.name = checkedName(input.name);
  if (input.visibility !== undefined) {
    if (!isVisibilityWord(input.visibility)) throw new DashboardError("visibility: send private, admins (managers only) or org.");
    // Narrowing to private is the owner's whatever their role; widening is publishing.
    if (input.visibility !== "private" && input.visibility !== before.visibility && !canPublish(viewer)) {
      throw new DashboardError(PUBLISH_REFUSAL, "forbidden");
    }
    changes.visibility = input.visibility;
  }
  if (input.filters !== undefined) changes.filters = await checkedFilters(db, input.filters);
  if (input.widgets !== undefined) changes.widgets = await checkedWidgets(db, input.widgets, before.widgets, viewer);
  if (input.tabs !== undefined) changes.tabs = checkedTabs(input.tabs);
  if (changes.tabs || changes.widgets) {
    const widgets = onKnownTabs(changes.widgets ?? before.widgets, (changes.tabs as Tab[] | undefined) ?? parseTabs(before.tabs));
    if (changes.widgets || JSON.stringify(widgets) !== JSON.stringify(before.widgets)) changes.widgets = widgets;
  }

  const [after] = await db
    .update(dashboards)
    .set({ ...changes, version: sql`${dashboards.version} + 1`, updatedAt: new Date(), updatedBy: viewer.id })
    .where(and(eq(dashboards.id, id), eq(dashboards.version, input.version)))
    .returning();
  if (!after) {
    throw new DashboardError(
      `${before.name} was changed since version ${input.version} (it is at version ${before.version} now): reload it and make your change again.`,
      "conflict",
    );
  }
  const keys = Object.keys(changes) as Array<keyof typeof changes>;
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "dashboard.updated",
    entityType: "dashboard",
    entityId: id,
    before: { ...Object.fromEntries(keys.map((k) => [k, before[k]])), version: before.version },
    after: { ...Object.fromEntries(keys.map((k) => [k, after[k]])), version: after.version },
  });
  return { version: after.version };
}

export async function deleteDashboard(db: DbOrTx, viewer: Viewer, id: string): Promise<void> {
  const before = await visibleRow(db, id, viewer);
  if (!canDeleteDashboard(before, viewer)) {
    throw new DashboardError(`Only the owner of ${before.name}, or a manager once it is shared, deletes it.`, "forbidden");
  }
  await db.delete(dashboards).where(eq(dashboards.id, id));
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "dashboard.deleted",
    entityType: "dashboard",
    entityId: id,
    before: snapshot(before),
  });
}

