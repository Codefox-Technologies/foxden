/**
 * Ancestry is read at the moment of asking, so a branch watch follows pages moved in and out. An explicit
 * Stop watching on the page itself wins over a branch or a space watch.
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, spaceWatches, watches, type WatchMode } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";

export interface WatchState {
  mode: WatchMode | null;
  /** What else makes them hear of it, when their own row does not say: a page above it, or its space. */
  through: { kind: "branch"; title: string } | { kind: "space"; name: string } | null;
}

/** Page rows above `pageId`, nearest first, as SQL: `up(id, title, depth)`, depth 1 being its parent. */
const ancestors = (pageId: string) => sql`
  WITH RECURSIVE up AS (
    SELECT id, parent_id, title, 0 AS depth FROM pages WHERE id = ${pageId}
    UNION ALL
    SELECT p.id, p.parent_id, p.title, up.depth + 1 FROM pages p JOIN up ON p.id = up.parent_id WHERE up.depth < 200
  )`;

export async function watchState(db: DbOrTx, viewer: Viewer, pageId: string): Promise<WatchState> {
  const [own] = await db.select({ mode: watches.mode }).from(watches).where(and(eq(watches.organisationId, viewer.organisationId), eq(watches.userId, viewer.id), eq(watches.pageId, pageId)));
  const [branch] = (await db.execute(sql`${ancestors(pageId)}
    SELECT up.title FROM up JOIN watches w ON w.page_id = up.id
     WHERE up.depth > 0 AND w.user_id = ${viewer.id} AND w.organisation_id = ${viewer.organisationId} AND w.mode = 'branch'
     ORDER BY up.depth LIMIT 1`)) as unknown as Array<{ title: string }>;
  const [space] = await db
    .select({ name: spaces.name })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
    .innerJoin(spaceWatches, and(eq(spaceWatches.spaceId, spaces.id), eq(spaceWatches.userId, viewer.id)))
    .where(and(eq(pages.id, pageId), eq(pages.organisationId, viewer.organisationId)));
  return { mode: own?.mode ?? null, through: branch ? { kind: "branch", title: branch.title } : space ? { kind: "space", name: space.name } : null };
}

/** Whether the viewer hears of this page now. */
export const isWatching = (s: WatchState) => s.mode === "page" || s.mode === "branch" || (s.mode !== "stopped" && s.through !== null);

export async function watchingSpace(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<boolean> {
  const [row] = await db.select({ spaceId: spaceWatches.spaceId }).from(spaceWatches).where(and(eq(spaceWatches.organisationId, viewer.organisationId), eq(spaceWatches.userId, viewer.id), eq(spaceWatches.spaceId, spaceId)));
  return !!row;
}

/** Not checked for reading the page: notify() does that for each. */
export async function watchersOf(db: DbOrTx, organisationId: string, pageId: string): Promise<string[]> {
  const rows = (await db.execute(sql`${ancestors(pageId)}
    SELECT DISTINCT who FROM (
      SELECT w.user_id AS who FROM watches w JOIN up ON w.page_id = up.id
       WHERE w.organisation_id = ${organisationId} AND ((up.depth = 0 AND w.mode IN ('page','branch')) OR (up.depth > 0 AND w.mode = 'branch'))
      UNION
      SELECT s.user_id FROM space_watches s JOIN pages p ON p.space_id = s.space_id
       WHERE p.id = ${pageId} AND s.organisation_id = ${organisationId}
    ) x
    WHERE who NOT IN (SELECT user_id FROM watches WHERE page_id = ${pageId} AND organisation_id = ${organisationId} AND mode = 'stopped')`)) as unknown as Array<{ who: string }>;
  return rows.map((r) => r.who);
}
