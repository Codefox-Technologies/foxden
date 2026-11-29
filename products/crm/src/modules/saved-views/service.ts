import { and, asc, eq, or, sql } from "drizzle-orm";
import type { Role, Visibility } from "@codefox/shared/access";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { companies, pipelineStages, pipelines, savedViewPins, savedViews, users, type SavedViewRow } from "@/db/schema";
import { writeAudit } from "@/modules/activities/service";
import { groupable, isBoardList } from "@/modules/boards/columns";
import { boardFields } from "@/modules/boards/service";
import { DEAL_GROUPS } from "@/modules/deals/board-focus";
import { checkCustomFilters } from "@/modules/custom-fields/lists";
import { activeCustomFields } from "@/modules/custom-fields/service";
import { CustomFieldError, type CustomEntity } from "@/modules/custom-fields/values";
import { MAX_VIEW_QUERY, VIEW_LISTS, VIEW_LIST_KEYS, isViewList, viewHref, viewName, viewQuery, type ViewList } from "./query";

/**
 * Saved views (runtime configurability; Corwin): who sees, changes and
 * pins which. Anyone saves views of their own; only an admin shares one with
 * everyone, as with dashboards (Bastian's PRD, section 6). Only the
 * person who saved a view changes it; an admin may also delete a shared one.
 * Pins are each person's own favourites, of any view they can see.
 */

/** A view change the service will not make, in a sentence for the person or agent who asked. */
export class SavedViewError extends Error {}

export interface Viewer {
  id: string;
  role: Role;
}

/** The two rungs of the suite's ladder a view uses: the saver's alone, or everyone's. */
type Level = Extract<Visibility, "private" | "org">;

export interface SavedView {
  id: string;
  list: ViewList;
  name: string;
  /** The list's own params, without the page. */
  query: string;
  /** Where it opens: the list's path with the query. */
  href: string;
  visibility: Level;
  ownerName: string | null;
  mine: boolean;
  pinned: boolean;
  canEdit: boolean;
  canDelete: boolean;
}

const canEdit = (row: Pick<SavedViewRow, "ownerId">, viewer: Viewer) => Boolean(row.ownerId) && row.ownerId === viewer.id;
const canDelete = (row: Pick<SavedViewRow, "ownerId" | "visibility">, viewer: Viewer) =>
  canEdit(row, viewer) || (viewer.role === "admin" && row.visibility === "org");

/**
 * The menu's order: views their owner placed (Corwin), in that order,
 * then the rest A to Z. A new view has no place yet, so it lands at the end.
 */
const ORDER = [asc(sql`${savedViews.position} = 0`), asc(savedViews.position), asc(sql`lower(${savedViews.name})`), asc(savedViews.createdAt)];

/** Every view the viewer can see, in `ORDER`: the shared ones and their own. */
export async function listSavedViews(db: DbOrTx, viewer: Viewer, list?: ViewList): Promise<SavedView[]> {
  const rows = await db
    .select({ row: savedViews, ownerName: users.name, pinnedBy: savedViewPins.userId })
    .from(savedViews)
    .leftJoin(users, eq(users.id, savedViews.ownerId))
    .leftJoin(savedViewPins, and(eq(savedViewPins.viewId, savedViews.id), eq(savedViewPins.userId, viewer.id)))
    .where(
      and(
        or(eq(savedViews.visibility, "org"), eq(savedViews.ownerId, viewer.id)),
        list ? eq(savedViews.list, list) : undefined,
      ),
    )
    .orderBy(...ORDER);
  // A list no longer offered (a CHECK widened and narrowed again) is left out rather than linked to nowhere.
  return rows.filter(({ row }) => isViewList(row.list)).map(({ row, ownerName, pinnedBy }) => shape(row, viewer, ownerName, pinnedBy !== null));
}

function shape(row: SavedViewRow, viewer: Viewer, ownerName: string | null, pinned: boolean): SavedView {
  const list = row.list as ViewList;
  return {
    id: row.id,
    list,
    name: row.name,
    query: row.query,
    href: viewHref(list, row.query),
    visibility: row.visibility === "org" ? "org" : "private",
    ownerName,
    mine: row.ownerId === viewer.id,
    pinned,
    canEdit: canEdit(row, viewer),
    canDelete: canDelete(row, viewer),
  };
}

/** The one answer for an id that is private to someone else or does not exist, so neither leaks which. */
async function visibleRow(db: DbOrTx, id: string, viewer: Viewer): Promise<SavedViewRow> {
  const [row] = await db.select().from(savedViews).where(eq(savedViews.id, id)).limit(1);
  if (!row || (row.visibility !== "org" && row.ownerId !== viewer.id)) {
    throw new SavedViewError(`No saved view ${id} that you can see. list_saved_views gives the ids.`);
  }
  return row;
}

async function viewOf(db: DbOrTx, id: string, viewer: Viewer): Promise<SavedView> {
  return (await listSavedViews(db, viewer)).find((v) => v.id === id)!;
}

function checkedName(input: unknown): string {
  const name = typeof input === "string" ? input.trim() : "";
  if (!name) throw new SavedViewError("name: give the view a name.");
  if (name.length > 60) throw new SavedViewError("name: keep it to 60 characters.");
  return name;
}

function checkedQuery(list: ViewList, input: unknown): string {
  if (typeof input !== "string") throw new SavedViewError("query: send the list's query as text, e.g. owner=usr_…&status=new.");
  const { query, unknown } = viewQuery(list, input);
  if (unknown.length) {
    throw new SavedViewError(
      `query: a ${list} view does not keep ${unknown.join(", ")}. It keeps ${VIEW_LISTS[list].params.join(", ")}.`,
    );
  }
  if (query.length > MAX_VIEW_QUERY) throw new SavedViewError(`query: keep it to ${MAX_VIEW_QUERY} characters.`);
  return query;
}

function checkedVisibility(input: unknown, viewer: Viewer): Level {
  if (input !== "private" && input !== "org") throw new SavedViewError("visibility: send private (just you) or org (everyone).");
  if (input === "org" && viewer.role !== "admin") {
    throw new SavedViewError("Only managers share a view with everyone, so yours stays private. Ask a manager to save one for the team.");
  }
  return input;
}

const snapshot = (row: SavedViewRow) => ({
  list: row.list,
  name: row.name,
  query: row.query,
  visibility: row.visibility,
  ownerId: row.ownerId,
  position: row.position,
});

function checkedPosition(input: unknown): number {
  if (typeof input !== "number" || !Number.isInteger(input) || input < 1) {
    throw new SavedViewError("position: send a whole number from 1, its place among your views of the list.");
  }
  return input;
}

/**
 * Put one of the owner's views at `place` (1 is first) among their views of
 * its list, and number the rest after it (Corwin). Past the end is last.
 */
async function placeView(db: DbOrTx, ownerId: string, row: SavedViewRow, place: number): Promise<void> {
  const mine = await db
    .select({ id: savedViews.id })
    .from(savedViews)
    .where(and(eq(savedViews.ownerId, ownerId), eq(savedViews.list, row.list)))
    .orderBy(...ORDER);
  const ids = mine.map((m) => m.id).filter((id) => id !== row.id);
  ids.splice(Math.min(place - 1, ids.length), 0, row.id);
  // ponytail: one update per view; a person keeps a handful per list.
  for (const [i, id] of ids.entries()) await db.update(savedViews).set({ position: i + 1 }).where(eq(savedViews.id, id));
}

/**
 * A new view's name from what it filters, as the list shows it (Corwin):
 * an owner, a company, a pipeline and a stage by their names, the rest spelled
 * out by `viewName`.
 */
async function suggestViewName(db: DbOrTx, list: ViewList, query: string): Promise<string> {
  const params = new URLSearchParams(query);
  const pick = (key: string) => params.get(key) || null;
  const labels: Record<string, Record<string, string>> = {};
  const add = (key: string, rows: Array<{ value: string; label: string }>) => {
    labels[key] = Object.fromEntries(rows.map((r) => [r.value, r.label]));
  };
  // One after the other: `db` may be a transaction, whose one connection takes a query at a time.
  const owner = pick("owner");
  if (owner) add("owner", await db.select({ value: users.id, label: users.name }).from(users).where(eq(users.id, owner)));
  const company = pick("companyId");
  if (company) add("companyId", await db.select({ value: companies.id, label: companies.name }).from(companies).where(eq(companies.id, company)));
  const pipeline = pick("pipeline");
  if (pipeline) add("pipeline", await db.select({ value: pipelines.slug, label: pipelines.name }).from(pipelines).where(eq(pipelines.slug, pipeline)));
  const stage = pick("stage");
  if (stage) add("stage", await db.select({ value: pipelineStages.slug, label: pipelineStages.name }).from(pipelineStages).where(eq(pipelineStages.slug, stage)).limit(1));
  return viewName(list, query, labels);
}

export interface SaveViewInput {
  /** Change this view; omit to save a new one. */
  viewId?: string;
  list?: string;
  name?: string;
  query?: string;
  visibility?: string;
  /** Its place among your views of the list, 1 first: the menu's up and down arrows. */
  position?: number;
  /**
   * The view as a board (Corwin): what it groups by, the card's fields
   * in order ([] for none) and the column added up under each column (null for
   * only the count), written into its query beside `view=board`.
   */
  board?: { group?: string; fields?: string[]; total?: string | null };
}

/** The lists that have a board, and so keep a board's card fields. */
const BOARD_LISTS: readonly ViewList[] = ["leads", "contacts", "companies", "deals"];

/** `query` with the board's settings written into it: the same params the board's Edit puts in the address. */
function withBoard(list: ViewList, query: string, board: NonNullable<SaveViewInput["board"]>): string {
  if (!BOARD_LISTS.includes(list)) throw new SavedViewError(`board: ${list} has no board. Boards: ${BOARD_LISTS.join(", ")}.`);
  const params = new URLSearchParams(query);
  params.set("view", "board");
  if (board.group !== undefined) params.set("group", board.group);
  if (board.fields !== undefined) params.set("fields", board.fields.length ? board.fields.join(",") : "-");
  if (board.total === null) params.delete("total");
  else if (board.total !== undefined) {
    if (list === "deals") throw new SavedViewError("board.total: the opportunities board already totals each column's value.");
    params.set("total", board.total);
  }
  // A board opens on the board, so the list's own default view is left out of the address.
  if (list === "deals") params.delete("view");
  return params.toString();
}

/**
 * A board's `group` is one of the fields its board groups by, or the view
 * would open on the default grouping and say nothing (the smoke test:
 * `group=job_type` was saved on the opportunities board, which groups by
 * stage, owner, brand and channel, and since by `cf.<key>` of its own
 * dropdown and yes/no fields).
 */
async function checkedGroup(db: DbOrTx, list: ViewList, query: string): Promise<void> {
  const group = new URLSearchParams(query).get("group");
  if (group === null) return;
  // An admin's dropdown or yes/no field as `cf.<key>`; on Leads, Contacts and Companies by its bare key too.
  const allowed: readonly string[] =
    list === "deals"
      ? [...DEAL_GROUPS, ...(await activeCustomFields(db, "deal")).filter(groupable).map((f) => `cf.${f.key}`)]
      : isBoardList(list)
        ? (await boardFields(db, list)).flatMap((f) => (f.custom ? [f.key, `cf.${f.key}`] : [f.key]))
        : [];
  if (!allowed.includes(group)) {
    throw new SavedViewError(`group: the ${list} board groups by ${allowed.join(", ")}, not “${group}”.`);
  }
}

/** The record type behind each list with fields of its own. */
export const VIEW_ENTITY: Partial<Record<ViewList, CustomEntity>> = {
  leads: "lead",
  contacts: "contact",
  companies: "company",
  deals: "deal",
  partners: "partner",
  partnerLeads: "partner_lead",
};

/**
 * Each `cf.<key>` filter names an active field of the list's record type and
 * a value its type reads (the smoke test: an "Emergency jobs" view
 * could not be saved, and a key nobody has would have opened on everything).
 */
async function checkedCustom(db: DbOrTx, list: ViewList, query: string): Promise<void> {
  const params = Object.fromEntries(new URLSearchParams(query));
  const entity = VIEW_ENTITY[list];
  if (!entity || !Object.keys(params).some((k) => k.startsWith("cf."))) return;
  try {
    checkCustomFilters(await activeCustomFields(db, entity), params);
  } catch (error) {
    if (error instanceof CustomFieldError) throw new SavedViewError(`query: ${error.message}`);
    throw error;
  }
}

/** Save a new view, or change one of your own: its name, its query (what is on screen now), who sees it, its place. */
export async function saveView(db: DbOrTx, viewer: Viewer, input: SaveViewInput): Promise<SavedView> {
  if (input.viewId === undefined) {
    if (!isViewList(input.list)) throw new SavedViewError(`list: send one of ${VIEW_LIST_KEYS.join(", ")}.`);
    const list = input.list;
    const id = newId("vw");
    const query = checkedQuery(list, input.board ? withBoard(list, input.query ?? "", input.board) : (input.query ?? ""));
    await checkedGroup(db, list, query);
    await checkedCustom(db, list, query);
    // No name: one from what it filters (the lists' Save as new view, Corwin).
    const name = input.name === undefined ? await suggestViewName(db, list, query) : checkedName(input.name);
    const [row] = await db
      .insert(savedViews)
      .values({
        id,
        list,
        name,
        query,
        ownerId: viewer.id,
        visibility: input.visibility === undefined ? "private" : checkedVisibility(input.visibility, viewer),
      })
      .returning();
    await writeAudit(db, { actorUserId: viewer.id, action: "saved_view.created", entityType: "saved_view", entityId: id, after: snapshot(row!) });
    return viewOf(db, id, viewer);
  }

  const before = await visibleRow(db, input.viewId, viewer);
  if (!canEdit(before, viewer)) {
    throw new SavedViewError("Only the person who saved a view changes it. Save one of your own instead (leave out viewId).");
  }
  if (input.list !== undefined && input.list !== before.list) throw new SavedViewError(`list: this view is on ${before.list} and stays there.`);
  const list = before.list as ViewList;
  if (input.position !== undefined) await placeView(db, viewer.id, before, checkedPosition(input.position));
  const raw = input.board ? withBoard(list, input.query ?? before.query, input.board) : input.query;
  const query = raw !== undefined ? checkedQuery(list, raw) : undefined;
  if (query !== undefined) {
    await checkedGroup(db, list, query);
    await checkedCustom(db, list, query);
  }
  const [after] = await db
    .update(savedViews)
    .set({
      ...(input.name !== undefined ? { name: checkedName(input.name) } : {}),
      ...(query !== undefined ? { query } : {}),
      ...(input.visibility !== undefined ? { visibility: checkedVisibility(input.visibility, viewer) } : {}),
      updatedAt: new Date(),
    })
    .where(eq(savedViews.id, before.id))
    .returning();
  await writeAudit(db, {
    actorUserId: viewer.id,
    action: "saved_view.updated",
    entityType: "saved_view",
    entityId: before.id,
    before: snapshot(before),
    after: snapshot(after!),
  });
  return viewOf(db, before.id, viewer);
}

/** Delete your own view, or as an admin a shared one. Everyone's pins of it go with it. */
export async function deleteView(db: DbOrTx, viewer: Viewer, id: string): Promise<void> {
  const row = await visibleRow(db, id, viewer);
  if (!canDelete(row, viewer)) {
    throw new SavedViewError("Only the person who saved a view deletes it, or a manager when it is shared with everyone.");
  }
  await db.delete(savedViews).where(eq(savedViews.id, id));
  await writeAudit(db, { actorUserId: viewer.id, action: "saved_view.deleted", entityType: "saved_view", entityId: id, before: snapshot(row) });
}

/** Pin a view you can see to your sidebar, or unpin it. Pinning twice is one pin. */
export async function pinView(db: DbOrTx, viewer: Viewer, id: string, pinned = true): Promise<SavedView> {
  await visibleRow(db, id, viewer);
  if (pinned) await db.insert(savedViewPins).values({ userId: viewer.id, viewId: id }).onConflictDoNothing();
  else await db.delete(savedViewPins).where(and(eq(savedViewPins.userId, viewer.id), eq(savedViewPins.viewId, id)));
  return viewOf(db, id, viewer);
}
