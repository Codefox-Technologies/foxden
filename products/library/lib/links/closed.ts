/**
 * The links in a page that lead where this reader may not go: they are shown `CLOSED_LINK_WORDS` in place
 * of the name. A space or a page that does not exist is answered exactly as one they cannot read, so
 * writing a link tells nobody what exists. A link with no prefix is into the page's own space, and one
 * that opens with a time (`[[10:30 standup]]`) is a title. Only how a link is drawn: the text is kept as
 * written.
 */
import { and, eq, inArray } from "drizzle-orm";
import { isSuitePrefix } from "@codefox/shared/contracts/suite-graph.ts";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces } from "@/lib/db/schema";
import { readableSpace, type Viewer } from "@/lib/spaces/access";
import { spaceIdsBySlug } from "@/lib/spaces/slug";
import { pageAddress } from "./href";
import { parseDoc, parseTarget } from "./parse";

/** Which of these targets are closed to the viewer: `space-slug:Page` as written, or `/p/<id>` (`pageAddress`). */
export async function closedTargets(db: DbOrTx, viewer: Viewer, targets: readonly string[]): Promise<string[]> {
  const byPage = new Map<string, string>();
  const bySlug = new Map<string, string>();
  for (const target of new Set(targets)) {
    const address = target.startsWith("/p/") ? pageAddress(target) : null;
    // A web address that is not a page's here is a link out: its `https:` is no space.
    const slug = address || /^https?:\/\//i.test(target) ? null : parseTarget(target).space;
    if (address) byPage.set(target, address.slice("/p/".length));
    else if (slug && !isSuitePrefix(slug) && !/^\d{1,2}$/.test(slug)) bySlug.set(target, slug);
  }
  const ids = [...new Set(byPage.values())];
  const spaceOf = await spaceIdsBySlug(db, viewer.organisationId, [...new Set(bySlug.values())]);
  const spaceIds = [...new Set(spaceOf.values())];
  const openPages = ids.length
    ? await db.select({ id: pages.id }).from(pages).innerJoin(spaces, eq(spaces.id, pages.spaceId)).where(and(eq(pages.organisationId, viewer.organisationId), inArray(pages.id, ids), readableSpace(viewer)))
    : [];
  const openSpaces = spaceIds.length ? await db.select({ id: spaces.id }).from(spaces).where(and(inArray(spaces.id, spaceIds), readableSpace(viewer))) : [];
  const open = new Set([...openPages, ...openSpaces].map((r) => r.id));
  return [...[...byPage].filter(([, id]) => !open.has(id)), ...[...bySlug].filter(([, slug]) => !open.has(spaceOf.get(slug) ?? ""))].map(([target]) => target);
}

export async function closedLinksIn(db: DbOrTx, viewer: Viewer, markdown: string | null | undefined): Promise<string[]> {
  // Reading a long doc takes a moment, so it is read only where it holds a link that could be closed.
  if (!markdown || !/\/p\/pge_|\[\[\s*[a-z0-9-]+:/.test(markdown)) return [];
  const origin = new URL(env().BASE_URL).origin;
  return closedTargets(db, viewer, parseDoc(markdown).links.flatMap((l) => (l.pageId ? (pageAddress(l.target, origin) ?? []) : l.target)));
}
