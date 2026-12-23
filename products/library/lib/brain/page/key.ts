import { and, eq, inArray, isNull } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";

/**
 * The reserved key of a space's overview page. The brain keeps it (./keep.ts), and a person may write one
 * by hand. The starter "Overview" (lib/templates/starters.ts) carries it, so its copy becomes one; a
 * template itself is never one.
 */
export const OVERVIEW_KEY = "overview";

/** Each of these spaces' live overview page, by space id. The caller passes only spaces its viewer reads. */
export async function overviewPages(db: DbOrTx, organisationId: string, spaceIds: string[]): Promise<Map<string, { id: string; title: string }>> {
  if (!spaceIds.length) return new Map();
  const rows = await db
    .select({ id: pages.id, title: pages.title, spaceId: pages.spaceId })
    .from(pages)
    .where(and(eq(pages.organisationId, organisationId), inArray(pages.spaceId, spaceIds), eq(pages.key, OVERVIEW_KEY), isNull(pages.trashedAt), isNull(pages.templateScope)));
  return new Map(rows.map((r) => [r.spaceId, { id: r.id, title: r.title }]));
}
