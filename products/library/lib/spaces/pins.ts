/**
 * Which of a type's spaces its sidebar section shows (0043; the owner's rulings 2 and 5): each person's
 * pins, stored on the server so they follow them across devices (`space_pins`), and "recent", the newest
 * `page_visits` row among a space's pages. A section whose type has no cap shows every space; a capped one shows
 * its pins (in the order they were pinned), then the spaces visited most recently, then the rest by name, up to
 * the cap, and the space on screen always, then "All <plural> · N".
 */
import { and, eq, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spacePins, spaces } from "@/lib/db/schema";
import { eachOf, type BulkOutcome } from "@/lib/bulk";
import { getSpace, NotFoundError, readableSpace, type Viewer } from "./access";

export interface SpaceRecency {
  pinnedAt: Date | null;
  visitedAt: Date | null;
}

/** Pins a space the viewer can read, or (`pinned` false) unpins it. Pinning one already pinned changes nothing. */
export async function pinSpace(db: DbOrTx, viewer: Viewer, spaceId: string, pinned: boolean): Promise<void> {
  if (pinned) {
    if (!(await getSpace(db, viewer, { id: spaceId }))) throw new NotFoundError("space");
    await db.insert(spacePins).values({ organisationId: viewer.organisationId, userId: viewer.id, spaceId }).onConflictDoNothing();
  } else {
    await db.delete(spacePins).where(and(eq(spacePins.userId, viewer.id), eq(spacePins.spaceId, spaceId)));
  }
}

/** A collection's picked spaces pinned or unpinned at once (den canon v9, 7.5), each as `pinSpace` takes one. */
export function pinSpaces(db: DbOrTx, viewer: Viewer, spaceIds: readonly string[], pinned: boolean): Promise<BulkOutcome> {
  return eachOf(spaceIds, (id) => pinSpace(db, viewer, id, pinned));
}

/** For each space the viewer pinned or visited a page of: when. A space they cannot read is never in it. */
export async function spaceRecency(db: DbOrTx, viewer: Viewer): Promise<Map<string, SpaceRecency>> {
  const rows = (await db.execute(sql`
    WITH visited AS (
      SELECT p.space_id, max(v.visited_at) AS at
      FROM page_visits v JOIN pages p ON p.id = v.page_id
      WHERE v.user_id = ${viewer.id} AND v.organisation_id = ${viewer.organisationId} AND p.trashed_at IS NULL
      GROUP BY p.space_id
    ), pinned AS (
      SELECT space_id, pinned_at AS at FROM space_pins WHERE user_id = ${viewer.id} AND organisation_id = ${viewer.organisationId}
    )
    SELECT coalesce(visited.space_id, pinned.space_id) AS space_id, pinned.at AS pinned_at, visited.at AS visited_at
    FROM visited FULL JOIN pinned ON pinned.space_id = visited.space_id
    WHERE coalesce(visited.space_id, pinned.space_id) IN (SELECT ${spaces.id} FROM ${spaces} WHERE ${readableSpace(viewer)})`)) as unknown as Array<{ space_id: string; pinned_at: Date | string | null; visited_at: Date | string | null }>;
  const at = (v: Date | string | null) => (v === null ? null : new Date(v));
  return new Map(rows.map((r) => [r.space_id, { pinnedAt: at(r.pinned_at), visitedAt: at(r.visited_at) }]));
}

/** Whether the viewer pinned this space. */
export async function isPinned(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<boolean> {
  const [row] = await db.select({ at: spacePins.pinnedAt }).from(spacePins).where(and(eq(spacePins.userId, viewer.id), eq(spacePins.spaceId, spaceId)));
  return !!row;
}
