import { and, asc, desc, eq, gt, gte, inArray, isNull, lt, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db/client";
import { favourites, pages, pageVisits, spaces, spaceTypes, users, versions, type PageKind, type TemplateScope, type VersionChannel } from "@/lib/db/schema";
import { typeColumns } from "@/lib/spaces/types";
import { activeSpace, canEditPages, getSpace, listSpaces, readableSpace, spaceTypeJoin, spaceViewColumns, spaceViewOf, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { AUTHORED_CHANNELS } from "@/lib/watches/auto";

/**
 * Each read joins through `readableSpace`, so a page that does not exist and one the viewer cannot read
 * come back the same: null, or absent from a list.
 */

/** How long a trashed page can be restored. Its final removal is the purge's, not this module's. */
export const TRASH_DAYS = 30;
export const trashCutoff = () => sql`now() - make_interval(days => ${TRASH_DAYS})`;

export interface TreePage {
  id: string;
  spaceId: string;
  parentId: string | null;
  title: string;
  kind: PageKind;
  sortKey: string;
  /** A template, and for whom (0035); null for an ordinary page. */
  templateScope: TemplateScope | null;
  /** Its key in its space (0047, lib/pages/keys.ts), or null. */
  key: string | null;
}

const treeColumns = {
  id: pages.id,
  spaceId: pages.spaceId,
  parentId: pages.parentId,
  title: pages.title,
  kind: pages.kind,
  sortKey: pages.sortKey,
  templateScope: pages.templateScope,
  key: pages.key,
};

/** A page as the rail's tree draws it (components/shell/PageTree.tsx): where it sits and its title, nothing more. */
export const railNode = (p: TreePage) => ({ id: p.id, spaceId: p.spaceId, parentId: p.parentId, title: p.title });

/** Every live page in every space the viewer can read that is not archived, in sibling order. */
export async function readablePages(db: DbOrTx, viewer: Viewer): Promise<TreePage[]> {
  return db
    .select(treeColumns)
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(activeSpace(viewer), isNull(pages.trashedAt)))
    .orderBy(asc(pages.sortKey), asc(pages.id));
}

export async function spacesWithPages(db: DbOrTx, viewer: Viewer): Promise<Set<string>> {
  const rows = await db
    .select({ id: spaces.id })
    .from(spaces)
    .where(
      and(
        activeSpace(viewer),
        sql`exists (select 1 from ${pages} where ${pages.organisationId} = ${spaces.organisationId} and ${pages.spaceId} = ${spaces.id} and ${pages.trashedAt} is null)`,
      ),
    );
  return new Set(rows.map((r) => r.id));
}

/** One readable space's live pages in sibling order: its tree (MCP's `list_pages`). Empty when the space is missing or unreadable. */
export async function spacePages(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<TreePage[]> {
  return db
    .select(treeColumns)
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(eq(pages.spaceId, spaceId), readableSpace(viewer), isNull(pages.trashedAt)))
    .orderBy(asc(pages.sortKey), asc(pages.id));
}

export function moveOptions(pages: TreePage[], page: { id: string; spaceId: string }, spaceName: string) {
  const children = Map.groupBy(pages, (p) => p.parentId);
  const out: Array<{ id: string; label: string }> = [{ id: "", label: `The top of ${spaceName}` }];
  const walk = (parentId: string | null, path: string[]) => {
    for (const p of children.get(parentId) ?? []) {
      if (p.spaceId !== page.spaceId || p.id === page.id) continue;
      if (p.kind !== "file") out.push({ id: p.id, label: [...path, p.title].join(" / ") });
      walk(p.id, [...path, p.title]);
    }
  };
  walk(null, []);
  return out;
}

/** An exact title can be outside the current search filters or below the first page of results. */
export async function pageWithTitle(db: DbOrTx, viewer: Viewer, spaceId: string, title: string) {
  const [match] = await db.select({ id: pages.id }).from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(eq(pages.spaceId, spaceId), readableSpace(viewer), isNull(pages.trashedAt), sql`lower(${pages.title}) = lower(${title.trim()})`))
    .orderBy(asc(pages.createdAt), asc(pages.id))
    .limit(1);
  return match ?? null;
}

export interface PageView extends TreePage {
  trashedAt: Date | null;
  createdAt: Date;
  space: SpaceView;
}

/** One page with its space and the viewer's right there, trashed or not; null when missing or unreadable. */
export async function getPage(db: DbOrTx, viewer: Viewer, pageId: string): Promise<PageView | null> {
  const [row] = await db
    .select({
      page: { ...treeColumns, trashedAt: pages.trashedAt, createdAt: pages.createdAt },
      space: spaceViewColumns(viewer),
      type: typeColumns,
    })
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .leftJoin(spaceTypes, spaceTypeJoin)
    .where(and(eq(pages.id, pageId), readableSpace(viewer)))
    .limit(1);
  if (!row) return null;
  return { ...row.page, space: spaceViewOf(viewer, row.space, row.type) };
}

/** A readable page's ancestors, root first. They share its space (0001's composite key), so its reader reads them. */
export async function breadcrumbs(db: DbOrTx, page: Pick<PageView, "parentId">): Promise<Array<{ id: string; title: string }>> {
  if (!page.parentId) return [];
  const rows = (await db.execute(sql`
    WITH RECURSIVE up AS (
      SELECT id, parent_id, title, 0 AS depth FROM pages WHERE id = ${page.parentId}
      UNION ALL
      SELECT p.id, p.parent_id, p.title, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id
    )
    SELECT id, title FROM up ORDER BY depth DESC`)) as unknown as Array<{ id: string; title: string }>;
  return rows.map((r) => ({ id: r.id, title: r.title }));
}

/** The page's newest version, read only after the page itself was found readable. */
export async function latestVersion(db: DbOrTx, pageId: string): Promise<{ number: number; markdown: string | null } | null> {
  const [row] = await db
    .select({ number: versions.number, markdown: versions.markdown })
    .from(versions)
    .where(eq(versions.pageId, pageId))
    .orderBy(desc(versions.number))
    .limit(1);
  return row ?? null;
}

export interface VersionRow {
  number: number;
  createdAt: Date;
  channel: VersionChannel;
  /** An MCP write's session: a version that carries one is an AI write, whatever its channel. */
  mcpSessionId: string | null;
  note: string | null;
  name: string | null;
  authorIds: string[];
  /** Each author by name; an imported version's git author, who is nobody here, as "<name> (imported)" (`authorNames`). */
  authors: string[];
  /** Saved and flagged; its text cannot leave Library, nor reach an agent identity. */
  credentialFlagged: boolean;
  /** The git commit a version copied in from git came from (0010), so its line can say "From git". */
  sourceCommit?: string | null;
}

export async function pageHistory(db: DbOrTx, viewer: Viewer, pageId: string, window?: { before?: number; limit: number }): Promise<VersionRow[] | null> {
  if (!(await getPage(db, viewer, pageId))) return null;
  const query = db
    .select({ number: versions.number, createdAt: versions.createdAt, channel: versions.channel, mcpSessionId: versions.mcpSessionId, note: versions.note, name: versions.name, authorIds: versions.authorIds, importedAuthor: versions.importedAuthor, sourceCommit: versions.sourceCommit, credentialFlagged: versions.credentialFlagged })
    .from(versions)
    .where(and(eq(versions.pageId, pageId), eq(versions.organisationId, viewer.organisationId), window?.before ? lt(versions.number, window.before) : undefined))
    .orderBy(desc(versions.number));
  const rows = await (window ? query.limit(window.limit) : query);
  const ids = [...new Set(rows.flatMap((r) => r.authorIds))];
  const people = ids.length
    ? await db.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.organisationId, viewer.organisationId), inArray(users.id, ids)))
    : [];
  const nameOf = new Map(people.map((p) => [p.id, p.name]));
  return rows.map(({ importedAuthor, ...r }) => ({ ...r, authors: authorNames(r.authorIds, importedAuthor, nameOf) }));
}

/** Never the importer, who is on the version's record (`imported_by`) and in the audit trail instead. */
export function authorNames(authorIds: string[], importedAuthor: string | null, nameOf: Map<string, string>): string[] {
  return [...authorIds.map((id) => nameOf.get(id) ?? "Someone"), ...(importedAuthor ? [`${importedAuthor} (imported)`] : [])];
}

export interface ListedPage {
  id: string;
  title: string;
  spaceName: string;
  at: Date;
  /** Its space is archived (0094): the page still opens by its address, read only, and the row says so. Said by favourites and by recents asked for them. */
  archived?: boolean;
}

/** A page in an archived space is left out unless `archived: "marked"` asks for it. */
export async function recentPages(db: DbOrTx, viewer: Viewer, limit = 8, opts: { archived?: "marked" } = {}): Promise<ListedPage[]> {
  return db
    .select({ id: pages.id, title: pages.title, spaceName: spaces.name, at: pageVisits.visitedAt, archived: sql<boolean>`${spaces.archivedAt} is not null` })
    .from(pageVisits)
    .innerJoin(pages, eq(pageVisits.pageId, pages.id))
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(eq(pageVisits.userId, viewer.id), isNull(pages.trashedAt), opts.archived === "marked" ? readableSpace(viewer) : activeSpace(viewer)))
    .orderBy(desc(pageVisits.visitedAt))
    .limit(limit);
}

export interface ChangedPage extends ListedPage {
  /** Who wrote the newest version: a person's or an agent's name, an import's author marked as imported, or null where nobody is named. */
  by: string | null;
  /** The newest version was written by an AI (an MCP write). */
  ai: boolean;
  /** The newest version is the page's first: it is new, not changed. */
  isNew: boolean;
}

/** The pages the viewer can read whose newest version is from the past `days` days, newest first: what happened lately. */
export async function changedPages(db: DbOrTx, viewer: Viewer, opts: { limit?: number; days?: number; now?: Date } = {}): Promise<ChangedPage[]> {
  const since = new Date((opts.now ?? new Date()).getTime() - (opts.days ?? 7) * 86_400_000);
  const newest = db
    .selectDistinctOn([versions.pageId], { pageId: versions.pageId, number: versions.number, at: versions.createdAt, channel: versions.channel, author: sql<string | null>`${versions.authorIds}[1]`.as("author"), importedAuthor: versions.importedAuthor })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), gte(versions.createdAt, since)))
    .orderBy(versions.pageId, desc(versions.number))
    .as("newest");
  const rows = await db
    .select({ id: pages.id, title: pages.title, spaceName: spaces.name, at: newest.at, channel: newest.channel, number: newest.number, by: users.name, importedAuthor: newest.importedAuthor })
    .from(newest)
    .innerJoin(pages, eq(newest.pageId, pages.id))
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .leftJoin(users, eq(users.id, newest.author))
    .where(and(isNull(pages.trashedAt), activeSpace(viewer)))
    .orderBy(desc(newest.at))
    .limit(opts.limit ?? 12);
  return rows.map((r) => ({ id: r.id, title: r.title, spaceName: r.spaceName, at: r.at, by: changedBy(r.by, r.importedAuthor), ai: r.channel === "mcp", isNew: r.number === 1 }));
}

/** Who a changed page's newest version names: its first author here, else the imported author by name (`authorNames`'s mark), else nobody. */
const changedBy = (name: string | null, importedAuthor: string | null): string | null => name ?? (importedAuthor ? `${importedAuthor} (imported)` : null);

/**
 * Only channels where being an author is writing (`AUTHORED_CHANNELS`): not an import, a mirror run, a
 * rename's link rewrite, an exported PDF or a fresh organisation's starters.
 */
export const writtenBy = (personId: string) => and(sql`${personId} = ANY(${versions.authorIds})`, inArray(versions.channel, [...AUTHORED_CHANNELS]));

export async function hasWritten(db: DbOrTx, viewer: Viewer): Promise<boolean> {
  const [row] = await db.select({ id: versions.id }).from(versions).where(and(eq(versions.organisationId, viewer.organisationId), writtenBy(viewer.id))).limit(1);
  return !!row;
}

export async function favouritePages(db: DbOrTx, viewer: Viewer): Promise<ListedPage[]> {
  return db
    .select({ id: pages.id, title: pages.title, spaceName: spaces.name, at: favourites.createdAt, archived: sql<boolean>`${spaces.archivedAt} is not null` })
    .from(favourites)
    .innerJoin(pages, eq(favourites.pageId, pages.id))
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(eq(favourites.userId, viewer.id), isNull(pages.trashedAt), readableSpace(viewer)))
    .orderBy(desc(favourites.createdAt));
}

export async function isFavourite(db: DbOrTx, viewer: Viewer, pageId: string): Promise<boolean> {
  const [row] = await db.select({ pageId: favourites.pageId }).from(favourites).where(and(eq(favourites.userId, viewer.id), eq(favourites.pageId, pageId))).limit(1);
  return !!row;
}

export interface TrashedPage {
  id: string;
  title: string;
  trashedAt: Date;
}

/** Each page trashed on its own in these spaces (its children went with it and come back with it), within the restore window, newest first. */
async function trashIn(db: DbOrTx, spaceIds: string[]): Promise<Array<TrashedPage & { space: { slug: string; name: string } }>> {
  if (!spaceIds.length) return [];
  const parent = alias(pages, "parent");
  const rows = await db
    .select({ id: pages.id, title: pages.title, trashedAt: pages.trashedAt, space: { slug: spaces.slug, name: spaces.name } })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .leftJoin(parent, eq(parent.id, pages.parentId))
    .where(
      and(
        inArray(pages.spaceId, spaceIds),
        gt(pages.trashedAt, trashCutoff()),
        or(isNull(parent.id), sql`${parent.trashedAt} IS DISTINCT FROM ${pages.trashedAt}`),
      ),
    )
    .orderBy(desc(pages.trashedAt));
  return rows.map((r) => ({ ...r, trashedAt: r.trashedAt! }));
}

/** A readable space's trash. Null when the space is missing or unreadable. */
export async function trashedPages(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<TrashedPage[] | null> {
  if (!(await getSpace(db, viewer, { id: spaceId }))) return null;
  return (await trashIn(db, [spaceId])).map(({ id, title, trashedAt }) => ({ id, title, trashedAt }));
}

/** The trash of every space the viewer may edit, so everything in it is theirs to restore. */
export async function trash(db: DbOrTx, viewer: Viewer) {
  return trashIn(db, (await listSpaces(db, viewer)).filter(canEditPages).map((s) => s.id));
}
