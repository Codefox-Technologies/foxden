/**
 * The neighbours are narrowed by search's own `filtered()`, and with `linkFrom` only to pages every reader
 * of the linking page reads. It reads in a transaction it always rolls back, so its `statement_timeout`
 * and HNSW settings never outlive it. A page is embedded after it is saved, so the version named is
 * usually the one before a save.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { readableSpaceIds } from "@/lib/links/queries";
import type { Viewer } from "@/lib/spaces/access";
import { hybridOn, vectorsReady } from "./hybrid-settings";
import { nearestPages, OutOfTime, outOfTime } from "./related";

/** How long a write waits for its `related` (lib/mcp/link-feedback.ts), in all. */
export const RELATED_TIMEOUT_MS = 300;

class LookedUp extends Error {}

export type Near = { version: number | null; pages: NearPage[]; timedOut?: true } | null;

interface NearPage {
  id: string;
  title: string;
  space: { id: string; slug: string; name: string };
  /** Its section nearest the page, as a search by meaning shows it: its heading and opening words. */
  snippet: string;
  /** 1 is the same meaning. */
  similarity: number;
}

/**
 * Null when hybrid search is off; `version` is null when the page has no vectors yet. With `timeoutMs`,
 * `timedOut` when it took longer.
 */
export async function pagesNearInMeaning(
  db: DbOrTx,
  viewer: Viewer,
  pageId: string,
  opts: { exclude?: string[]; limit?: number; withoutFlagged?: boolean; minSimilarity?: number; linkFrom?: string; timeoutMs?: number } = {},
): Promise<Near> {
  if (opts.timeoutMs === undefined) return look(db, viewer, pageId, opts, async () => {});
  // One deadline for the whole lookup: each statement may take only what is left of it.
  const deadline = Date.now() + Math.max(0, Math.floor(opts.timeoutMs));
  let answer: Near = null;
  try {
    await db.transaction(async (tx) => {
      const within = async () => {
        const left = Math.ceil(deadline - Date.now());
        if (left < 1) throw new OutOfTime();
        await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${left}`));
      };
      answer = await look(tx, viewer, pageId, opts, within);
      // It only reads, so it keeps nothing: rolled back, its own transaction (or, inside a dry run's, its savepoint)
      // takes its settings with it, where a released savepoint would leave them on for the rest of the outer one.
      throw new LookedUp();
    });
  } catch (e) {
    if (e instanceof LookedUp) return answer;
    if (outOfTime(e)) return { version: null, pages: [], timedOut: true };
    throw e;
  }
  return answer;
}

async function look(
  db: DbOrTx,
  viewer: Viewer,
  pageId: string,
  opts: { exclude?: string[]; limit?: number; withoutFlagged?: boolean; minSimilarity?: number; linkFrom?: string },
  within: () => Promise<void>,
): Promise<Near> {
  await within();
  if (!(await hybridOn(db, viewer.organisationId)) || !(await vectorsReady(db))) return null;
  await within();
  const [own] = (await db.execute(sql`
    SELECT pe.version
      FROM page_embeddings pe
      JOIN pages p ON p.id = pe.page_id
     WHERE pe.page_id = ${pageId} AND pe.organisation_id = ${viewer.organisationId} AND pe.error IS NULL
       AND EXISTS (SELECT 1 FROM page_chunks c WHERE c.page_id = pe.page_id AND c.model = pe.model)
       AND p.space_id IN ${readableSpaceIds(viewer)} AND p.trashed_at IS NULL
       AND p.space_id IN (SELECT id FROM spaces WHERE organisation_id = ${viewer.organisationId} AND hybrid_search IS NOT FALSE)`)) as unknown as Array<{ version: number }>;
  if (!own) return { version: null, pages: [] };
  const near = await nearestPages(db, viewer, pageId, { limit: opts.limit ?? 3, minSimilarity: opts.minSimilarity, withoutFlagged: opts.withoutFlagged, linkFrom: opts.linkFrom, exclude: opts.exclude, within });
  return {
    version: Number(own.version),
    pages: near.map((n) => ({
      id: n.id,
      title: n.title,
      space: n.space,
      snippet: n.to.heading ? `${n.to.heading}: ${n.to.excerpt}` : n.to.excerpt,
      similarity: Math.round(n.similarity * 100) / 100,
    })),
  };
}
