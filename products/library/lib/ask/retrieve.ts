/**
 * Finding the pages an answer may read (design §13.2). Ask reads what search reads: docs (mirrored ones
 * included), and the text extracted from files and artifacts.
 *
 * 1. **Search, any word** (lib/search/query.ts, `match: "any"`): the question's words ORed, in the spaces the asker
 *    can read and Ask may read (`askReads`), narrowed to one space when asked there, leaving out every page whose
 *    indexed version is flagged (`withoutFlagged`), which also leaves out a file not scanned yet (a file is flagged
 *    until the extractor clears it).
 * 2. **One step of `related`** from the top three: Library pages only (the suite's records are after launch), each
 *    readable, in a space Ask may read, and in the space asked in, up to `LIBRARY_ASK_PAGES` in all.
 * 3. **The flagged ones,** found by the same search without `withoutFlagged`, only so the panel can name what it left
 *    out: the asker may open those pages, so naming them leaks nothing, and nothing of them is read.
 *
 * Nothing here is read for the model. lib/ask/context.ts rereads each page as the asker when it builds the payload,
 * so a page lost between finding and building is never sent.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaces } from "@/lib/db/schema";
import { related, type LinkEnd } from "@/lib/links/queries";
import { search } from "@/lib/search/query";
import type { Viewer } from "@/lib/spaces/access";

export interface Found {
  /** The pages to read, best first. */
  pages: LinkEnd[];
  /** Pages that matched but hold a flagged credential: named, never read. */
  flagged: LinkEnd[];
}

/** How many of the best hits `related` walks from. */
export const RELATED_FROM = 3;

const end = (p: LinkEnd): LinkEnd => ({ id: p.id, title: p.title, kind: p.kind, space: { id: p.space.id, slug: p.space.slug, name: p.space.name } });

export async function retrieve(db: DbOrTx, asker: Viewer, text: string, scope: { spaceId: string | null }, limits: { pages: number }): Promise<Found> {
  const filters = scope.spaceId ? { spaceId: scope.spaceId } : {};
  const opts = { match: "any" as const, askReads: true, limit: limits.pages };
  const clean = await search(db, asker, text, filters, { ...opts, withoutFlagged: true });
  const all = await search(db, asker, text, filters, opts);
  const pages = clean.hits.map(end);
  const chosen = new Set(pages.map((p) => p.id));
  const flagged = all.hits.filter((h) => !chosen.has(h.id)).map(end);

  const near = new Map<string, LinkEnd>();
  for (const from of pages.slice(0, RELATED_FROM)) {
    for (const p of (await related(db, asker, from.id, { depth: 1 }))?.pages ?? []) {
      if (!chosen.has(p.id) && (!scope.spaceId || p.space.id === scope.spaceId)) near.set(p.id, end(p));
    }
  }
  if (near.size && pages.length < limits.pages) {
    const spaceIds = [...new Set([...near.values()].map((p) => p.space.id))];
    const readable = new Set(
      (await db.select({ id: spaces.id }).from(spaces).where(and(eq(spaces.organisationId, asker.organisationId), inArray(spaces.id, spaceIds), eq(spaces.askReads, true)))).map((s) => s.id),
    );
    for (const p of near.values()) if (readable.has(p.space.id) && pages.length < limits.pages && !flagged.some((f) => f.id === p.id)) pages.push(p);
  }
  return { pages, flagged };
}
