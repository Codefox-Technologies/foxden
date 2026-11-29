import { and, asc, countDistinct, eq, inArray, isNull, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, versions, type PageKind, type TemplateScope } from "@/lib/db/schema";
import { activeSpace, readableSpace, type Viewer } from "@/lib/spaces/access";
import { isFolder } from "./folder";

/**
 * The reads home, a space's page list, a page's own list of the pages inside it and search draw from:
 * how much a space holds and when it last changed, and what each page is (its kind, its file's name,
 * whether it is a folder, `isFolder`). Each joins through `readableSpace`, like every shell read
 * (`queries.ts`), so nothing in a space the viewer cannot read is counted or described (§7.5).
 */

/** A page's newest version, as a correlated subquery on the outer `pages` row. */
const newest = (expression: string) => sql.raw(`(SELECT ${expression} FROM versions v WHERE v.page_id = pages.id ORDER BY v.number DESC LIMIT 1)`);

/** `isFolder`'s facts about the outer `pages` row that a query reads the same way wherever it asks. */
const emptyDoc = sql<boolean>`coalesce(${newest("octet_length(v.markdown) = 0")}, false)`;
const liveDoc = sql<boolean>`EXISTS (SELECT 1 FROM doc_state d WHERE d.page_id = pages.id AND d.state <> 'idle')`;

export interface SpaceSummary {
  /** Live pages, the trash's not counted. */
  pages: number;
  /** When a live page last got a version with something in it, written by someone here; null for a space with none. */
  changedAt: Date | null;
}

/** Every readable space's live page count and last change, by space id. A space with no pages is absent. */
export async function spaceSummaries(db: DbOrTx, viewer: Viewer): Promise<Map<string, SpaceSummary>> {
  const rows = await db
    .select({
      spaceId: spaces.id,
      pages: countDistinct(pages.id),
      // An empty version (a folder an import made, a page just started) is not a change worth naming, nor is one nobody
      // here wrote (what a fresh organisation starts with, an imported or mirrored commit by someone not here).
      changedAt: sql`max(${versions.createdAt}) FILTER (WHERE (${versions.markdown} IS NULL OR octet_length(${versions.markdown}) > 0) AND cardinality(${versions.authorIds}) > 0)`.mapWith(versions.createdAt),
    })
    .from(spaces)
    .innerJoin(pages, and(eq(pages.spaceId, spaces.id), isNull(pages.trashedAt)))
    .leftJoin(versions, eq(versions.pageId, pages.id))
    .where(activeSpace(viewer))
    .groupBy(spaces.id);
  return new Map(rows.map((r) => [r.spaceId, { pages: r.pages, changedAt: r.changedAt }]));
}

export interface HomeFigures {
  /** Pairs of pages the viewer can open with a link between them, either way, each pair once (the graph's threads). */
  links: number;
  /** Pages whose newest version was made in the past seven days. */
  changed: number;
  /** Pages an AI (an MCP write) first wrote to in the past seven days. */
  byAgents: number;
}

/**
 * Home's figures (den canon v9, 4.5: an overview's summary), counted over the spaces the viewer can open (`spaceIds`,
 * already filtered by access) and the pages not in the trash, exactly as the graph under them counts its own line
 * (components/graph/Constellation.tsx), so the band and the graph never disagree.
 */
export async function homeFigures(db: DbOrTx, viewer: Viewer, spaceIds: readonly string[], now = new Date()): Promise<HomeFigures> {
  if (!spaceIds.length) return { links: 0, changed: 0, byAgents: 0 };
  const since = new Date(now.getTime() - 7 * 86_400_000).toISOString();
  const rows = (await db.execute(sql`
    WITH p AS (SELECT id FROM pages WHERE organisation_id = ${viewer.organisationId} AND space_id = ANY(${sql.param([...spaceIds])}::text[]) AND trashed_at IS NULL),
    v AS (
      SELECT v.page_id, max(v.created_at) AS changed, min(v.created_at) FILTER (WHERE v.channel = 'mcp') AS ai_at
        FROM versions v JOIN p ON p.id = v.page_id GROUP BY v.page_id)
    SELECT (SELECT count(*) FROM (SELECT DISTINCT least(l.from_page_id, l.to_page_id), greatest(l.from_page_id, l.to_page_id)
                                    FROM links l JOIN p a ON a.id = l.from_page_id JOIN p b ON b.id = l.to_page_id
                                   WHERE l.organisation_id = ${viewer.organisationId} AND l.from_page_id <> l.to_page_id) x)::int AS links,
           (SELECT count(*) FROM v WHERE changed >= ${since}::timestamptz)::int AS changed,
           (SELECT count(*) FROM v WHERE ai_at >= ${since}::timestamptz)::int AS agents`)) as unknown as Array<{ links: number; changed: number; agents: number }>;
  const row = rows[0];
  return { links: row?.links ?? 0, changed: row?.changed ?? 0, byAgents: row?.agents ?? 0 };
}

export interface SpaceTreeRow {
  id: string;
  parentId: string | null;
  title: string;
  kind: PageKind;
  /** When its newest version was made. */
  changedAt: Date | null;
  /** A file page's name, from its newest version. */
  fileName: string | null;
  /** A doc whose newest version has no text (`isFolder`'s `empty`; an empty version is no change either). */
  empty: boolean;
  /** A live session is open on it (`isFolder`'s `live`). */
  live: boolean;
  madeAsFolder: boolean;
  /** A template, and for whom (0035): its glyph says so. */
  templateScope: TemplateScope | null;
}

/** What a page list shows of each row; whether a row holds pages is the list's own to see. */
const treeColumns = {
  id: pages.id,
  parentId: pages.parentId,
  title: pages.title,
  kind: pages.kind,
  changedAt: sql`${newest("v.created_at")}`.mapWith(versions.createdAt),
  fileName: sql<string | null>`${newest("v.file_name")}`,
  empty: emptyDoc,
  live: liveDoc,
  madeAsFolder: pages.madeAsFolder,
  templateScope: pages.templateScope,
};

/** One readable space's live pages in sibling order, with what its page list shows of each. Empty when the space is missing or unreadable. */
export async function spaceTree(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<SpaceTreeRow[]> {
  return db
    .select(treeColumns)
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(eq(pages.spaceId, spaceId), readableSpace(viewer), isNull(pages.trashedAt)))
    .orderBy(asc(pages.sortKey), asc(pages.id));
}

/**
 * Every live page under one page, at any depth, in sibling order, as `spaceTree` draws them: what a
 * folder shows as its body, and a doc lists under its text. Empty when the page holds none, or is in
 * a space the viewer cannot read. A child shares its parent's space (the composite key in 0001), so
 * the walk stays on the space's tree index.
 */
export async function pagesInside(db: DbOrTx, viewer: Viewer, page: { id: string; spaceId: string }): Promise<SpaceTreeRow[]> {
  const under = sql`(
    WITH RECURSIVE down AS (
      SELECT id FROM pages WHERE space_id = ${page.spaceId} AND parent_id = ${page.id} AND trashed_at IS NULL
      UNION ALL
      SELECT c.id FROM pages c JOIN down ON c.space_id = ${page.spaceId} AND c.parent_id = down.id WHERE c.trashed_at IS NULL
    )
    SELECT id FROM down)`;
  const rows = await db
    .select(treeColumns)
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(eq(pages.spaceId, page.spaceId), sql`${pages.id} IN ${under}`, readableSpace(viewer), isNull(pages.trashedAt)))
    .orderBy(asc(pages.sortKey), asc(pages.id));
  // Tree order: each page, then what it holds. Sibling order is the query's, kept by each group.
  const byParent = new Map<string | null, SpaceTreeRow[]>();
  for (const r of rows) byParent.set(r.parentId, [...(byParent.get(r.parentId) ?? []), r]);
  const out: SpaceTreeRow[] = [];
  const walk = (parentId: string) => { for (const r of byParent.get(parentId) ?? []) { out.push(r); walk(r.id); } };
  walk(page.id);
  return out;
}

export interface PageFacts {
  kind: PageKind;
  fileName: string | null;
  /** `isFolder`. */
  folder: boolean;
}

/** What each of these pages is, by id, for the ones the viewer can read (trashed or not); the rest are absent. */
export async function pageFacts(db: DbOrTx, viewer: Viewer, ids: readonly string[]): Promise<Map<string, PageFacts>> {
  if (!ids.length) return new Map();
  const rows = await db
    .select({
      id: pages.id,
      kind: pages.kind,
      fileName: sql<string | null>`${newest("v.file_name")}`,
      empty: emptyDoc,
      live: liveDoc,
      holdsPages: sql<boolean>`EXISTS (SELECT 1 FROM pages c WHERE c.space_id = pages.space_id AND c.parent_id = pages.id AND c.trashed_at IS NULL)`,
      madeAsFolder: pages.madeAsFolder,
    })
    .from(pages)
    .innerJoin(spaces, eq(pages.spaceId, spaces.id))
    .where(and(inArray(pages.id, [...ids]), readableSpace(viewer)));
  return new Map(rows.map((r) => [r.id, { kind: r.kind, fileName: r.fileName, folder: isFolder(r) }]));
}

/**
 * The shared space Home's first step points a newcomer at (`ordered` is busiest first): the one last worked in, and
 * `latest` says so; else, where nothing was written yet, the first one that is not a mirror. Null with none.
 */
export function firstStepSpace<T extends { space: { kind: string }; changedAt: Date | null }>(ordered: readonly T[]): { at: T; latest: boolean } | null {
  const shared = ordered.filter((x) => x.space.kind !== "personal");
  const worked = shared.find((x) => x.changedAt !== null);
  if (worked) return { at: worked, latest: true };
  const first = shared.find((x) => x.space.kind !== "mirrored") ?? shared[0];
  return first ? { at: first, latest: false } : null;
}
