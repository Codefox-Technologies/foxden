import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { favourites } from "@/lib/db/schema";
import { NotFoundError, type Viewer } from "@/lib/spaces/access";
import { getPage } from "./queries";

/** A person's own marks on pages they can read: favourites and visits. Neither grants or reveals anything. */

/** Favourites or unfavourites a live page the viewer can read; answers whether it is now a favourite. */
export async function setFavourite(db: DbOrTx, viewer: Viewer, pageId: string, on: boolean): Promise<boolean> {
  const page = await getPage(db, viewer, pageId);
  if (!page || page.trashedAt) throw new NotFoundError();
  if (on) {
    await db.insert(favourites).values({ organisationId: viewer.organisationId, userId: viewer.id, pageId }).onConflictDoNothing();
  } else {
    await db.delete(favourites).where(and(eq(favourites.userId, viewer.id), eq(favourites.pageId, pageId)));
  }
  return on;
}

/**
 * Records that the viewer opened a page they can read (recents), and the version they were shown, its
 * newest (§6.4). Answers the version they had seen before, or null: what "changed since I last
 * looked" compares from. The caller has already found it readable.
 */
export async function recordVisit(db: DbOrTx, viewer: Viewer, pageId: string): Promise<number | null> {
  // The CTE reads the row as it was before this statement wrote it.
  const [row] = (await db.execute(sql`
    WITH before AS (SELECT seen_version FROM page_visits WHERE user_id = ${viewer.id} AND page_id = ${pageId})
    INSERT INTO page_visits (organisation_id, user_id, page_id, seen_version)
    VALUES (${viewer.organisationId}, ${viewer.id}, ${pageId}, (SELECT max(number) FROM versions WHERE page_id = ${pageId}))
    ON CONFLICT (user_id, page_id) DO UPDATE SET visited_at = now(), seen_version = EXCLUDED.seen_version
    RETURNING (SELECT seen_version FROM before) AS before`)) as unknown as Array<{ before: number | null }>;
  return row?.before ?? null;
}
