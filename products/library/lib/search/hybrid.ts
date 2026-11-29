/**
 * Hybrid search (design §13.1, ruling D6): Postgres's keyword ranking (lib/search/query.ts, unchanged) and the
 * sections nearest in meaning (`page_chunks`, 0052), merged by reciprocal rank fusion: each page scores
 * 1 / (60 + its rank) in each list it is in, so a page both lists rank well comes first, and either list alone still
 * counts.
 *
 * **Exactly the keyword search's rights.** The vectors are narrowed by the same `filtered()` the keyword half uses
 * (readable spaces only, nothing in the trash, the filters, an agent's flagged versions left out, Ask's spaces), in
 * the same statement, so meaning reaches no page, title, snippet or count that keywords could not. lib/search/
 * hybrid-leak.int.test.ts holds it to that, beside the keyword leak test. A rendition folds into its doc by meaning as
 * it does by words (`foldedInto`, H8): one hit a document, under the same rule.
 *
 * A page found by meaning alone, with none of the words searched for, must be at least `LIBRARY_HYBRID_MIN_SIMILARITY`
 * alike, and at most `MEANING_PAGES` such pages join a search, so a search for nonsense still finds nothing.
 * Whenever hybrid search cannot run (switched off, no pgvector, no embedding model, the model not answering), the
 * answer is the keyword search's, exactly, and `modeNote` says why (what it waits for only when hybrid was asked for).
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { env } from "@/lib/config/env";
import { libraryEmbedder, type LibraryEmbedder } from "@/lib/ai/embedder";
import type { Viewer } from "@/lib/spaces/access";
import type { PageKind } from "@/lib/db/schema";
import { filtered, foldedInto, RANKED, search, SEARCH_LIMIT, tsquery, withRenditions, type SearchFilters, type SearchHit, type SearchResults } from "./query";
import { HYBRID_NOT_SERVED_WORDS, HYBRID_WORDS, embedNotServed, hybridOn, vectorsReady } from "./hybrid-settings";

export type SearchMode = "keyword" | "hybrid";
export const SEARCH_MODES: readonly SearchMode[] = ["keyword", "hybrid"];

/** How a hit was found: by its words, by its meaning, or both. */
export type MatchedBy = "keyword" | "meaning" | "both";

export interface HybridHit extends SearchHit {
  matchedBy: MatchedBy;
}

export interface HybridResults extends Omit<SearchResults, "hits"> {
  hits: HybridHit[];
  /** What ran. */
  mode: SearchMode;
  /** Why hybrid search did not run when it was asked for, or was on; null when it ran or was not wanted. */
  modeNote: string | null;
}

/** Reciprocal rank fusion's constant (Cormack et al.): a higher rank counts, but no one list decides alone. */
const RRF_K = 60;
/** The most pages one search adds by meaning alone, with none of the words in them. */
export const MEANING_PAGES = 20;
/** Sections the vector half considers before it groups them by page. */
const NEAREST_SECTIONS = 200;
/** How long what was searched for may take to embed before the search answers by keywords alone. */
export const QUERY_EMBED_MS = 4000;

const UNAVAILABLE = "Search by meaning is not answering just now, so these are matches for the words alone.";

/**
 * What a search says when the embedder refused it. Admin answering that it has no embedding model to serve (a fresh
 * install with no AI key) is a server still waiting for AI, not an outage: said only when meaning was asked for, as
 * every other "cannot run" reason is. Any other refusal is "not answering just now".
 */
export function refusalNote(err: unknown, asked: boolean): string | null {
  if (err instanceof Error && embedNotServed(err.message)) return asked ? HYBRID_NOT_SERVED_WORDS : null;
  return UNAVAILABLE;
}

/** After the embedder fails a search, how long searches go by words alone before it is asked again. */
const RESTING_MS = 60_000;
const resting = new WeakMap<LibraryEmbedder, number>();
/** The last refusal, so the searches that follow it while it rests say the same thing about it. */
const restingErr = new WeakMap<LibraryEmbedder, unknown>();
let boxEmbedder: LibraryEmbedder | null = null;
/** The box's own embedder, made once per process, so a failure rests it for every search here. */
const theEmbedder = () => (boxEmbedder ??= libraryEmbedder());

/** Recent query vectors, by organisation, model and text: a search paged with "Show more" embeds its words once. */
const queryCache = new Map<string, { vector: number[]; model: string; at: number }>();
const QUERY_CACHE_MAX = 500;
const QUERY_CACHE_MS = 10 * 60_000;

async function queryVector(embedder: LibraryEmbedder, viewer: Viewer, text: string): Promise<{ vector: number[]; model: string }> {
  const key = `${viewer.organisationId}\u0000${embedder.model ?? ""}\u0000${text}`;
  const hit = queryCache.get(key);
  if (hit && Date.now() - hit.at < QUERY_CACHE_MS) return hit;
  const answer = await embedder.embed([text], "query", { asker: { id: viewer.id }, timeoutMs: QUERY_EMBED_MS });
  const entry = { vector: answer.vectors[0]!, model: answer.model, at: Date.now() };
  if (queryCache.size >= QUERY_CACHE_MAX) queryCache.delete(queryCache.keys().next().value!);
  queryCache.set(key, entry);
  return entry;
}

interface NearRow {
  id: string;
  title: string;
  kind: PageKind;
  space_id: string;
  slug: string;
  space_name: string;
  changed_at: string | Date;
  distance: number;
  excerpt: string;
  heading: string;
  keyword: boolean;
}

/** The readable pages nearest in meaning, best first, each with its nearest section, narrowed exactly as keywords are. */
async function nearest(
  db: DbOrTx,
  viewer: Viewer,
  q: { vector: number[]; model: string },
  words: ReturnType<typeof tsquery>,
  filters: SearchFilters,
  opts: { limit: number; withoutFlagged?: boolean; askReads?: boolean; minSimilarity: number },
): Promise<NearRow[]> {
  const where = filtered(viewer, filters, opts);
  const keyword = words ? sql`ps.document @@ ${words}` : sql`false`;
  const memberKeyword = words ? sql`EXISTS (SELECT 1 FROM page_search kps WHERE kps.page_id = b.page_id AND kps.document @@ ${words})` : sql`false`;
  return db.transaction(async (tx) => {
    // HNSW keeps scanning past sections the filters drop until it has enough (pgvector 0.8's iterative scans).
    await tx.execute(sql`SET LOCAL hnsw.ef_search = 200`);
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    // The vector is a parameter, not a joined value, so the planner can walk the HNSW index in distance order.
    const v = sql`${`[${q.vector.join(",")}]`}::vector`;
    return (await tx.execute(sql`
      WITH near AS MATERIALIZED (
        SELECT c.page_id, c.embedding <=> ${v} AS distance, c.excerpt, c.heading
          FROM page_chunks c
          JOIN page_search ps ON ps.page_id = c.page_id
          JOIN spaces hs ON hs.id = ps.space_id AND hs.hybrid_search IS NOT FALSE
         WHERE c.organisation_id = ${viewer.organisationId} AND c.model = ${q.model} AND ${where}
         ORDER BY c.embedding <=> ${v}
         LIMIT ${NEAREST_SECTIONS}
      ),
      best AS (
        SELECT DISTINCT ON (page_id) page_id, distance, excerpt, heading FROM near ORDER BY page_id, distance
      ),
      -- A rendition answered as its doc (H8), with the nearest section of either, and whether any of them has the words.
      folded AS (
        SELECT DISTINCT ON (f.head) f.head AS page_id, f.distance, f.excerpt, f.heading, bool_or(f.kw) OVER (PARTITION BY f.head) AS member_keyword
          FROM (SELECT ${foldedInto(where, sql`b.page_id`)} AS head, b.*, ${memberKeyword} AS kw FROM best b) f
         ORDER BY f.head, f.distance
      )
      SELECT ps.page_id AS id, ps.title, ps.kind, s.id AS space_id, s.slug, s.name AS space_name, ps.changed_at,
             b.distance, b.excerpt, b.heading, (b.member_keyword OR ${keyword}) AS keyword
        FROM folded b
        JOIN page_search ps ON ps.page_id = b.page_id
        JOIN spaces s ON s.id = ps.space_id
       WHERE b.member_keyword OR ${keyword} OR 1 - b.distance >= ${opts.minSimilarity}
       ORDER BY b.distance, ps.page_id
       LIMIT ${opts.limit}`)) as unknown as NearRow[];
  });
}

const asKeyword = (r: SearchResults, mode: SearchMode, modeNote: string | null): HybridResults => ({
  ...r,
  hits: r.hits.map((h) => ({ ...h, matchedBy: "keyword" as const })),
  mode,
  modeNote,
});

/**
 * Search as `search()` does, by meaning too where hybrid search is on. `mode` asks for one: unset, it is hybrid
 * wherever it is on for the organisation and runs, keyword otherwise. Same arguments and the same rights as
 * `search()`; the answer adds what ran, why hybrid did not, and how each hit was found.
 */
export async function hybridSearch(
  db: DbOrTx,
  viewer: Viewer,
  text: string,
  filters: SearchFilters = {},
  opts: { limit?: number; withoutFlagged?: boolean; askReads?: boolean; mode?: SearchMode; embedder?: LibraryEmbedder; minSimilarity?: number } = {},
): Promise<HybridResults> {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? SEARCH_LIMIT), 1), RANKED);
  const keywordOnly = () => search(db, viewer, text, filters, { limit, withoutFlagged: opts.withoutFlagged, askReads: opts.askReads });
  if (opts.mode === "keyword" || !text.trim()) return asKeyword(await keywordOnly(), "keyword", null);

  const embedder = opts.embedder ?? theEmbedder();
  const on = await hybridOn(db, viewer.organisationId);
  const why = !on ? HYBRID_WORDS.off : !(await vectorsReady(db)) ? HYBRID_WORDS["no-extension"] : !embedder.configured ? HYBRID_WORDS["no-embed-model"] : null;
  // Unasked, a search where hybrid cannot run is a keyword search with nothing to explain: what it waits for is an
  // admin's to read on Settings, not a line under every search.
  if (why) return asKeyword(await keywordOnly(), "keyword", opts.mode === "hybrid" ? why : null);

  // An embedder that just failed (a key refused, Admin with no embedding key, an outage) rests a minute, so a search
  // does not wait on it each time; the extractor's pass records why, for Settings.
  if ((resting.get(embedder) ?? 0) > Date.now()) return asKeyword(await keywordOnly(), "keyword", refusalNote(restingErr.get(embedder), opts.mode === "hybrid"));
  let q: { vector: number[]; model: string };
  try {
    q = await queryVector(embedder, viewer, text.trim().slice(0, 2000));
  } catch (err) {
    resting.set(embedder, Date.now() + RESTING_MS);
    restingErr.set(embedder, err);
    return asKeyword(await keywordOnly(), "keyword", refusalNote(err, opts.mode === "hybrid"));
  }
  const words = tsquery(text);
  const [kw, near] = await Promise.all([
    keywordOnly(),
    nearest(db, viewer, q, words, filters, {
      limit: Math.max(limit, MEANING_PAGES),
      withoutFlagged: opts.withoutFlagged,
      askReads: opts.askReads,
      minSimilarity: opts.minSimilarity ?? env().LIBRARY_HYBRID_MIN_SIMILARITY,
    }),
  ]);

  // Reciprocal rank fusion over the two lists; a tie keeps the keyword order.
  const score = new Map<string, number>();
  kw.hits.forEach((h, i) => score.set(h.id, 1 / (RRF_K + i + 1)));
  near.forEach((r, i) => score.set(r.id, (score.get(r.id) ?? 0) + 1 / (RRF_K + i + 1)));
  const byMeaning = new Set(near.map((r) => r.id));
  const kwIds = new Set(kw.hits.map((h) => h.id));
  // Pages found by meaning alone, at most MEANING_PAGES: the keyword half's count is exact, these are added to it.
  const meaningOnly = near.filter((r) => !r.keyword).slice(0, MEANING_PAGES);
  const merged: HybridHit[] = [
    ...kw.hits.map((h): HybridHit => ({ ...h, matchedBy: byMeaning.has(h.id) ? "both" : "keyword" })),
    ...near
      .filter((r) => r.keyword && !kwIds.has(r.id))
      // A keyword match below the keyword half's limit, found again by meaning: shown with its section, as both.
      .map((r): HybridHit => ({ ...hitOf(r), matchedBy: "both" })),
    ...meaningOnly.map((r): HybridHit => ({ ...hitOf(r), matchedBy: "meaning" })),
  ];
  const order = new Map(kw.hits.map((h, i) => [h.id, i]));
  merged.sort((a, b) => (score.get(b.id) ?? 0) - (score.get(a.id) ?? 0) || (order.get(a.id) ?? Infinity) - (order.get(b.id) ?? Infinity));
  return {
    total: kw.total + meaningOnly.length,
    hits: await withRenditions(db, viewer, merged.slice(0, limit), !!opts.withoutFlagged),
    notSearchable: kw.notSearchable,
    mode: "hybrid",
    modeNote: null,
  };
}

/** A page found by meaning, as a hit: its nearest section's heading and opening words as the snippet, nothing marked. */
function hitOf(r: NearRow): SearchHit {
  const text = r.heading ? `${r.heading}: ${r.excerpt}` : r.excerpt;
  return {
    id: r.id,
    title: r.title,
    kind: r.kind,
    space: { id: r.space_id, slug: r.slug, name: r.space_name },
    snippet: text ? [{ text, hit: false }] : [],
    changedAt: new Date(r.changed_at),
    titleMatch: false,
  };
}
