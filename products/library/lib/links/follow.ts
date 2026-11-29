/**
 * Following a `[[link]]` from a page (design §7.3): the page it names, found as its index finds it
 * (`resolveTitles`: by title, then alias, the oldest first, in the space it names or the linking
 * page's own), and only when the person can read it and it is not in the trash. Anything else is
 * answered as missing, with the title the link names, so a click never says whether a page they
 * cannot read exists (§7.5). Null when the linking page is one they cannot read. A link to a section
 * (`[[Page#Heading]]` or `[[Page#anchor-id]]`) carries its anchor (lib/doc/anchors.ts), so the click
 * lands on that section.
 */
import type { DbOrTx } from "@/lib/db/client";
import { anchorSlug } from "@/lib/doc/anchors";
import { getPage } from "@/lib/pages/queries";
import { canEditPages, getSpace, type Viewer } from "@/lib/spaces/access";
import { parseTarget } from "./parse";
import { key, resolveTitles } from "./write";

/**
 * `writeIn` is the space a missing page would be written in, only where the person may write there: a space they
 * edit holds no page they cannot read, so offering to write it tells them nothing they could not see (§7.5).
 */
export type Followed = { page: string; anchor?: string } | { missing: string; writeIn?: string };

export async function followLink(db: DbOrTx, viewer: Viewer, fromPageId: string, target: string): Promise<Followed | null> {
  const from = await getPage(db, viewer, fromPageId);
  if (!from) return null;
  const { space, title, anchor } = parseTarget(target);
  const missing = { missing: title || target.trim() };
  if (!title) return missing;
  const into = space ? await getSpace(db, viewer, { slug: space }) : from.space;
  const spaceId = into?.id;
  if (!spaceId) return missing;
  const id = (await resolveTitles(db, viewer.organisationId, [{ spaceId, title }])).get(key(spaceId, title));
  const page = id ? await getPage(db, viewer, id) : null;
  if (!page || page.trashedAt) return into && into.kind !== "mirrored" && canEditPages(into) ? { ...missing, writeIn: spaceId } : missing;
  return anchor ? { page: page.id, anchor: anchorSlug(anchor) } : { page: page.id };
}
