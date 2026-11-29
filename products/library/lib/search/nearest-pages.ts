/**
 * The pages nearest in meaning to a page, as a write's answer offers them (H18, lib/mcp/link-feedback.ts `related`): a
 * thin reading of `nearestPages` (lib/search/related.ts, the one implementation, which the gardener's links by meaning
 * use too) in its `page` mode (the page's one averaged vector, one indexed search: tens of milliseconds where the
 * gardener's section-by-section mode takes about a second), with no call to a model, adding the version the page was
 * read for meaning from.
 *
 * - **A budget of its own on the write path** (`timeoutMs`, `RELATED_TIMEOUT_MS`): one deadline across its statements,
 *   in a transaction of its own that it always rolls back, as `mentionTargets` (lib/graph/suggestions.ts) does, so its
 *   `statement_timeout` and HNSW settings never outlive it, even as a savepoint inside a dry run's transaction. Out of
 *   time, it answers `timedOut` and the write goes on without it; out of time only in `nearestPages`' wider look, it
 *   answers the pages the first look found.
 *
 * - **Exactly search's rights**, `nearestPages`': the neighbours are narrowed by search's own `filtered()` (readable
 *   spaces only, nothing in the trash, an agent's credential-flagged versions left out), in the same statement, so
 *   meaning reaches no page, title, snippet or count a search could not. lib/search/hybrid-leak.int.test.ts holds it.
 * - **Only where hybrid search is on**: the organisation's switch and pgvector; null when it cannot answer. A page with
 *   no vectors yet (a page is read for meaning by the extractor after it is saved, never on the write path) is answered
 *   with no version, so the caller says so rather than guessing.
 * - **What it is based on.** The vectors are of the version the extractor last read (`page_embeddings.version`), which
 *   the answer names: right after a save, usually the version before it.
 * - **Never a template or a page inside one, a rendition or an instructions page** (a mold is no neighbour; a
 *   rendition's doc is the page, H8), never the page itself.
 * - **Where it is offered as a link** (`linkFrom`, a write's `related`), only a page every reader of the linking page
 *   reads: its own space, or one open to the whole organisation (`everyReaderReads`, lib/links/queries.ts).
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

export interface NearPage {
  id: string;
  title: string;
  space: { id: string; slug: string; name: string };
  /** Its section nearest the page, as a search by meaning shows it: its heading and opening words. */
  snippet: string;
  /** 1 is the same meaning. */
  similarity: number;
}

/**
 * The readable pages nearest `pageId` in meaning, best first, at most `limit` (3), each at least `minSimilarity` alike
 * (search's own floor unless given), leaving out `exclude` (the pages it links already), and with `linkFrom` only the
 * pages a link from that space may name. Null when hybrid search is off here; `version` is the version its vectors were
 * made from, null (and no pages) when it has none yet. With `timeoutMs`, `timedOut` (and no pages) when it took longer.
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
  const near = await nearestPages(db, viewer, pageId, { mode: "page", limit: opts.limit ?? 3, minSimilarity: opts.minSimilarity, withoutFlagged: opts.withoutFlagged, linkFrom: opts.linkFrom, exclude: opts.exclude, within });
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
