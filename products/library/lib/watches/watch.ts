/**
 * Someone who cannot read a page or space is told it does not exist. Stop watching is a row of its own
 * (`stopped`), so it wins over a later edit's watch and over one on the space.
 */
import { and, eq } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaceWatches, watches } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { getSpace, NotFoundError, type Viewer } from "@/lib/spaces/access";

export type PageWatchChoice = "page" | "branch" | "stopped";

export async function setPageWatch(db: DbOrTx, viewer: Viewer, pageId: string, mode: PageWatchChoice): Promise<{ title: string }> {
  if (!["page", "branch", "stopped"].includes(mode)) throw new Error("That is not a way to watch a page.");
  const page = await getPage(db, viewer, pageId);
  if (!page) throw new NotFoundError();
  const now = new Date();
  await db
    .insert(watches)
    .values({ organisationId: viewer.organisationId, userId: viewer.id, pageId, mode, how: "chosen", createdAt: now, updatedAt: now })
    .onConflictDoUpdate({ target: [watches.organisationId, watches.userId, watches.pageId], set: { mode, how: "chosen", updatedAt: now } });
  return { title: page.title };
}

export async function setSpaceWatch(db: DbOrTx, viewer: Viewer, spaceId: string, on: boolean): Promise<{ name: string }> {
  const space = await getSpace(db, viewer, { id: spaceId });
  if (!space) throw new NotFoundError("space");
  if (on) await db.insert(spaceWatches).values({ organisationId: viewer.organisationId, userId: viewer.id, spaceId }).onConflictDoNothing();
  else await db.delete(spaceWatches).where(and(eq(spaceWatches.organisationId, viewer.organisationId), eq(spaceWatches.userId, viewer.id), eq(spaceWatches.spaceId, spaceId)));
  return { name: space.name };
}
