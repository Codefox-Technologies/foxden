/**
 * A type's collection page (`/spaces/<key>`, 0043; den canon v9, 7.5, a group's page) and All spaces (`/spaces`): every
 * space of one type, or of every type, that the viewer can read and that is not archived (0094), the last changed
 * first unless they choose another order, a page at a time by keyset (`@codefox/shared/list/cursor`), narrowed by name,
 * by what the viewer may do there and by their pins. Each row carries what the type's columns can show: its pages, its
 * members, when it last changed and when it was made. Reading is `readableSpace`'s, as everywhere (§7.5).
 */
import { and, asc, desc, eq, ilike, ne, or, sql, type SQL } from "drizzle-orm";
import { SPACE_RIGHTS, spaceRightIncludes, visibleVisibilitiesFor } from "@codefox/shared/access";
import { decodeCursor, encodeCursor } from "@codefox/shared/list/cursor.ts";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, spaceTypes } from "@/lib/db/schema";
import { activeSpace, anothersPersonalSql, canEditPages, memberRightOf, spaceTypeJoin, spaceViewColumns, spaceViewOf, type SpaceView, type Viewer } from "./access";
import { typeColumns } from "./types";

export const COLLECTION_PAGE = 50;
export const COLLECTION_ACCESS = ["edit", "read"] as const;
export type CollectionAccess = (typeof COLLECTION_ACCESS)[number];

/** How a collection is ordered: by when a page last changed (the default), by name, or by when it was made. */
export const COLLECTION_SORTS = ["recent", "name", "new"] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number];

export interface CollectionFilter {
  /** Words its name holds. */
  q?: string | null;
  /** What the viewer may do there: change its pages, or only read them. */
  access?: CollectionAccess | null;
  /** Only the ones the viewer pinned. */
  pinned?: boolean;
  /** Its order; `recent` when unsaid. */
  sort?: CollectionSort | null;
  /** The keyset position after which this page starts (`encodeCursor`), or null for the first. */
  cursor?: string | null;
}

export interface CollectionRow {
  space: SpaceView;
  canEdit: boolean;
  pinned: boolean;
  pages: number;
  members: number;
  /** When a page of it last got a version; null while it has none. */
  changedAt: Date | null;
  createdAt: Date;
}

const like = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/** What each order sorts by, as SQL over the spaces row called `t`, and which way: the newest or the first letter leads. */
const changedOf = (t: string) => sql.raw(`(select max(v.created_at) from versions v join pages p on p.id = v.page_id where p.space_id = ${t}.id and p.trashed_at is null)`);
const ORDER: Record<CollectionSort, { key: (t: string) => SQL; desc: boolean }> = {
  recent: { key: (t) => sql`coalesce(${changedOf(t)}, ${sql.raw(`${t}.created_at`)})`, desc: true },
  name: { key: (t) => sql.raw(`lower(${t}.name)`), desc: false },
  new: { key: (t) => sql.raw(`${t}.created_at`), desc: true },
};

/**
 * One page of the spaces the viewer can read and that are not archived: one type's (`typeId`), or every type's with
 * null (All spaces, the viewer's own personal space left out: it is in their sidebar; an agent's they manage beside it
 * is listed, since this is where they find it). With it, how many there are in all
 * under the same filter, how many of those are linked to a record (the scope line says so, `linkedWords`), and the
 * next page's cursor. The cursor names the last space seen, and its place in the order is read again from the row, so
 * no sort key is carried or loses precision on the way; it is honoured only for a space this list shows the viewer.
 */
export async function typeCollection(db: DbOrTx, viewer: Viewer, typeId: string | null, filter: CollectionFilter = {}): Promise<{ rows: CollectionRow[]; total: number; linked: number; next: string | null; invalidCursor: boolean }> {
  const pinnedSql = sql<boolean>`exists (select 1 from space_pins sp where sp.space_id = ${spaces.id} and sp.user_id = ${viewer.id})`;
  // The edit right, in a space that is not a mirror: what `canEditPages` reads, as SQL.
  const editors = SPACE_RIGHTS.filter((r) => spaceRightIncludes(r, "edit"));
  // A manager of the organisation manages every space it reads but a private one (`spaceRightFor`).
  const managesByRole = viewer.role === "admin" && viewer.kind !== "agent";
  const editsSql = sql`((coalesce(${memberRightOf(viewer)}, '') = any(${sql.param(editors)}::text[]) or (${managesByRole} and ${spaces.visibility} = any(${sql.param(visibleVisibilitiesFor(viewer))}::text[]))) and ${spaces.kind} <> 'mirrored')`;
  const kindOf = typeId ? eq(spaces.typeId, typeId) : or(ne(spaces.kind, "personal"), anothersPersonalSql(viewer))!;
  const where: SQL[] = [activeSpace(viewer), kindOf];
  const q = filter.q?.trim();
  if (q) where.push(ilike(spaces.name, like(q)));
  if (filter.access === "edit") where.push(editsSql);
  if (filter.access === "read") where.push(sql`not ${editsSql}`);
  if (filter.pinned) where.push(pinnedSql);
  const [{ total, linked }] = (await db
    .select({ total: sql<number>`count(*)::int`, linked: sql<number>`(count(*) filter (where ${spaces.linkedRecordId} is not null))::int` })
    .from(spaces)
    .where(and(...where))) as [{ total: number; linked: number }];

  const order = ORDER[filter.sort ?? "recent"];
  const decoded = decodeCursor(filter.cursor ?? null);
  // The cursor names a space, and a person may hand in any id. Its place in the order is read only for a space this
  // very list would show them (the same gate as its rows, type and all): one they cannot read, an archived or deleted
  // one, or no space at all is an invalid cursor, answered exactly as a malformed one, so a cursor never says where
  // a space they cannot see sorts (its name, when it was made, when it last changed).
  const base = and(activeSpace(viewer), kindOf);
  const position =
    decoded && decoded !== "invalid" && !(await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.id, decoded.id), base)).limit(1)).length
      ? "invalid"
      : decoded;
  const after =
    position && position !== "invalid"
      ? sql`(${order.key("spaces")}, ${spaces.id}) ${sql.raw(order.desc ? "<" : ">")} (select ${order.key("a")}, a.id from spaces a where a.id = ${position.id} and a.organisation_id = ${viewer.organisationId})`
      : undefined;
  const found = await db
    .select({
      ...spaceViewColumns(viewer),
      type: typeColumns,
      createdAt: spaces.createdAt,
      pinned: pinnedSql,
      pages: sql<number>`(select count(*)::int from ${pages} p where p.space_id = ${spaces.id} and p.trashed_at is null)`,
      members: sql<number>`(select count(*)::int from space_members m where m.space_id = ${spaces.id})`,
      changedAt: sql<string | null>`${changedOf("spaces")}`,
    })
    .from(spaces)
    .leftJoin(spaceTypes, spaceTypeJoin)
    .where(and(...where, after))
    .orderBy(order.desc ? sql`${order.key("spaces")} desc` : sql`${order.key("spaces")} asc`, order.desc ? desc(spaces.id) : asc(spaces.id))
    .limit(COLLECTION_PAGE + 1);
  const more = found.length > COLLECTION_PAGE;
  const rows = found.slice(0, COLLECTION_PAGE).map(({ type, createdAt, pinned, pages: n, members, changedAt, ...row }) => {
    const space = spaceViewOf(viewer, row, type);
    return { space, canEdit: canEditPages(space), pinned: !!pinned, pages: n, members, changedAt: changedAt ? new Date(changedAt) : null, createdAt };
  });
  const last = rows.at(-1);
  return { rows, total, linked, next: more && last ? encodeCursor({ k: null, id: last.space.id }) : null, invalidCursor: position === "invalid" };
}

/** How many rooms the viewer can see in each of these spaces (`listRooms`' answer, counted by space). */
export function roomCounts(rooms: ReadonlyArray<{ space: { id: string } }>, spaceIds: readonly string[]): Map<string, number> {
  const wanted = new Set(spaceIds);
  const counts = new Map<string, number>();
  for (const r of rooms) if (wanted.has(r.space.id)) counts.set(r.space.id, (counts.get(r.space.id) ?? 0) + 1);
  return counts;
}
