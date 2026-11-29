import { and, asc, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages } from "@/lib/db/schema";
import type { Viewer } from "@/lib/spaces/access";
import { templatesFor } from "@/lib/templates/list";
import { INSTRUCTIONS_KEY } from "./instructions";

/**
 * The template a space's own instructions for agents can start from (./instructions.ts): one of the templates New
 * page offers the viewer in that space (its own, and the organisation's where its managers allow them) that carries
 * the key `instructions`, so its copy becomes the space's instructions page. The starter "Instructions for agents" is
 * one (lib/templates/starters.ts). Null where the space offers none, or the viewer cannot read it: the screen then
 * offers no button, and says where a manager adds the starter. Copying it is `copyTemplate`'s, with every check it makes.
 */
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
