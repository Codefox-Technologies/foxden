import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { templatesFor } from "@/lib/templates/list";
import { INSTRUCTIONS_KEY } from "./instructions";

export async function instructionsStarter(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<{ id: string; title: string } | null> {
  const offered = await templatesFor(db, viewer, spaceId);
  const ids = offered ? [...offered.own, ...offered.organisation].map((t) => t.id) : [];
  if (!ids.length) return null;
  const [starter] = await db
    .select({ id: pages.id, title: pages.title })
    .from(pages)
    .where(and(inArray(pages.id, ids), eq(pages.key, INSTRUCTIONS_KEY)))
    .orderBy(asc(pages.title), asc(pages.id))
    .limit(1);
  return starter ?? null;
}
