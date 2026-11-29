/**
 * The pages nearest a page by meaning (H9; hybrid search's vectors, 0052, design §13.1), from the vectors already
 * kept for its sections (`page_chunks`). **No model is called**: nothing is embedded here, so this costs no AI and
 * works wherever the extractor has embedded the page.
 *
 * - **Exactly search's rights.** The page asked about must be one the viewer may find by search, and every page
 *   offered is narrowed by the same `filtered()` the keyword and meaning halves of search use (readable spaces only,
 *   nothing in the trash, an agent's credential-flagged versions left out), in the same statement, and only from a
 *   space whose managers let its pages be embedded. A page the viewer cannot open is never offered or named, and no
 *   count of them is answered. The trade-off accepted for `page` mode's speed: whether its answer is short, and
 *   whether it takes a second, wider look (and so how long it takes), depend on how many sections of pages the
 *   viewer cannot open sit near the page, which says nothing about which pages those are.
 * - **Pages that stand for themselves.** A rendition (H8: its doc stands for it), a template or a page inside one,
 *   and a space's instructions page are never offered; a folder has no text, so no vectors, and never appears.
 * - **Two ways to compare** (`mode`). `sections` (the default, the gardener's): each of the page's first sections
 *   against every section, so a suggestion can quote the two that matched best, one of each page, and how alike they
 *   are; up to 8 searches in one statement, about a second on a space of hundreds of pages. `page` (a write's
 *   `related`, which must be quick): the page's sections averaged into one vector and one indexed search, H18's, tens
 *   of milliseconds; it answers the section of each page nearest that vector, and `from` is null. The organisation's
 *   nearest sections are read first (a bounded number, by the index, where it has many) and every check follows in the
 *   same statement, so a reader who may open few of them can be answered with fewer pages than asked for
 *   (`PAGE_LOOKS`). Either way at least `minSimilarity` alike (cosine similarity, 0 to 1).
 * - **Off where hybrid search is off** for the organisation, or the vectors table is not there: the answer is empty.
 *
 * The one implementation: the gardener's link suggestions (lib/brain/garden/run.ts) call it, and a write's
 * `links.related` through `pagesNearInMeaning` (lib/search/nearest-pages.ts, H18), which adds the version read for
 * meaning; small on purpose, for any caller that wants "pages like this one".
 */
import { sql, type SQL } from "drizzle-orm";
import { driverErrorOf } from "@codefox/shared/http/action.ts";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { env } from "@/lib/config/env";
import { spacesEveryReaderReads } from "@/lib/links/queries";
import { INSTRUCTIONS_KEY } from "@/lib/pages/instructions";
import type { Viewer } from "@/lib/spaces/access";
import { hybridOn, vectorsReady } from "./hybrid-settings";
import { filtered } from "./query";

export interface RelatedPage {
  id: string;
  title: string;
  kind: PageKind;
  space: { id: string; slug: string; name: string };
  /** How alike the two best-matching sections are: cosine similarity, 0 to 1. */
  similarity: number;
  /**
   * Those two sections: one of the page asked about (`from`), one of this page (`to`), each its heading path and opening
   * words. `from` is null in `page` mode, which compares the page as a whole.
   */
  from: { heading: string; excerpt: string } | null;
  to: { heading: string; excerpt: string };
}

export interface NearestOptions {
  /** At most this many, best first (default 5, at most `NEAREST_MAX`). */
  limit?: number;
  /** The least similarity a page is offered at (default the box's `LIBRARY_HYBRID_MIN_SIMILARITY`). */
  minSimilarity?: number;
  /** Only pages in these spaces; every space the viewer reads otherwise. */
  spaceIds?: string[];
  /**
   * Only pages a link from a page of this space may name: its own space, or one open to the whole organisation, so
   * every reader of the linking page reads it (`everyReaderReads`, lib/links/queries.ts).
   */
  linkFrom?: string;
  /** Leave out these pages (a write's: the pages its text links already). */
  exclude?: string[];
  /** Leave out a page that links to this one or that it links to. */
  unlinked?: boolean;
  /** Leave out pages whose indexed version is credential-flagged, as an agent's search does. */
  withoutFlagged?: boolean;
  /** `sections` (the default) or `page`: see the header. */
  mode?: "sections" | "page";
  /**
   * Called before each statement, to hold a caller's one deadline across them (lib/search/nearest-pages.ts' budget):
   * it throws `OutOfTime` once the deadline has passed, and may give the statement a `statement_timeout`.
   */
  within?: () => Promise<void>;
}

/** What `within` throws once the caller's deadline has passed. */
export class OutOfTime extends Error {}
/** SQLSTATE 57014: a statement cancelled, as a budget's `statement_timeout` cancels one. */
const QUERY_CANCELED = "57014";
/** Whether `e` is the caller's deadline: `within`'s `OutOfTime`, or a statement its `statement_timeout` cancelled. */
export const outOfTime = (e: unknown): boolean => e instanceof OutOfTime || driverErrorOf(e)?.code === QUERY_CANCELED;

export const NEAREST_MAX = 20;

/**
 * The organisation's pages that are a template or inside one (0035 marks only a template's own page; the pages under
 * it are its contents), as a subquery for `NOT IN`.
 */
export const templatedPageIds = (organisationId: string): SQL => sql`(
  WITH RECURSIVE down AS (
    SELECT id FROM pages WHERE organisation_id = ${organisationId} AND template_scope IS NOT NULL
    UNION
    SELECT k.id FROM pages k JOIN down ON k.parent_id = down.id
  ) SELECT id FROM down)`;
/** The page's own sections compared: its first ones, where a page says what it is about. */
const OWN_SECTIONS = 8;
/** Sections of other pages considered for each of its own, before they are grouped by page. */
const PER_SECTION = 20;
/**
 * In `page` mode, how many of the organisation's sections nearest the page's one vector are read before any check
 * (`asAWhole`). An organisation with no more sections than the widest look is read whole; a bigger one by the index, a
 * first look, then one wider look when the checks left fewer pages than asked for and the first could have missed
 * some. Never more than the widest.
 */
const PAGE_LOOKS = [400, 2000] as const;
const WIDEST_LOOK = PAGE_LOOKS[PAGE_LOOKS.length - 1];

interface Row {
  id: string;
  title: string;
  kind: PageKind;
  space_id: string;
  slug: string;
  space_name: string;
  similarity: number;
  from_heading: string | null;
  from_excerpt: string | null;
  heading: string;
  excerpt: string;
}

/** The pages nearest `pageId` by meaning that `viewer` may open, best first; empty where hybrid search is off. */
export async function nearestPages(db: DbOrTx, viewer: Viewer, pageId: string, opts: NearestOptions = {}): Promise<RelatedPage[]> {
  const within = opts.within ?? (async () => {});
  await within();
  if (!(await vectorsReady(db))) return [];
  await within();
  if (!(await hybridOn(db, viewer.organisationId))) return [];
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? 5), 1), NEAREST_MAX);
  const min = opts.minSimilarity ?? env().LIBRARY_HYBRID_MIN_SIMILARITY;
  const where = filtered(viewer, {}, { withoutFlagged: opts.withoutFlagged });
  const inSpaces = opts.spaceIds ? sql`AND ps.space_id = ANY(${sql.param(opts.spaceIds)}::text[])` : sql``;
  const linkable = opts.linkFrom ? sql`AND ps.space_id IN ${spacesEveryReaderReads(viewer.organisationId, opts.linkFrom)}` : sql``;
  const exclude = opts.exclude?.length ? sql`AND c.page_id <> ALL(${sql.param(opts.exclude)}::text[])` : sql``;
  const unlinked = opts.unlinked
    ? sql`AND NOT EXISTS (SELECT 1 FROM links l WHERE l.organisation_id = ${viewer.organisationId}
            AND ((l.from_page_id = ${pageId} AND l.to_page_id = c.page_id) OR (l.from_page_id = c.page_id AND l.to_page_id = ${pageId})))`
    : sql``;
  const stands = sql`p.rendition_of IS NULL AND p.key IS DISTINCT FROM ${INSTRUCTIONS_KEY} AND c.page_id NOT IN ${templatedPageIds(viewer.organisationId)}`;
  return db.transaction(async (tx) => {
    // HNSW keeps scanning past sections the filters drop until it has enough (pgvector 0.8's iterative scans).
    await within();
    await tx.execute(sql`SET LOCAL hnsw.ef_search = 200`);
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    await within();
    const rows = opts.mode === "page" ? await asAWhole(tx) : ((await tx.execute(sql`
      WITH mine AS (
        SELECT c.heading, c.excerpt, c.embedding, c.model
          FROM page_chunks c
         WHERE c.organisation_id = ${viewer.organisationId} AND c.page_id = ${pageId}
           AND EXISTS (SELECT 1 FROM page_search ps WHERE ps.page_id = c.page_id AND ${where})
         ORDER BY c.ordinal
         LIMIT ${OWN_SECTIONS}
      ),
      near AS (
        SELECT m.heading AS from_heading, m.excerpt AS from_excerpt, n.page_id, n.heading, n.excerpt, n.distance
          FROM mine m
          CROSS JOIN LATERAL (
            SELECT c.page_id, c.heading, c.excerpt, c.embedding <=> m.embedding AS distance
              FROM page_chunks c
              JOIN page_search ps ON ps.page_id = c.page_id
              JOIN spaces hs ON hs.id = ps.space_id AND hs.hybrid_search IS NOT FALSE
              JOIN pages p ON p.id = c.page_id
             WHERE c.organisation_id = ${viewer.organisationId} AND c.model = m.model AND c.page_id <> ${pageId} AND ${where} ${inSpaces} ${linkable} ${exclude}
               AND ${stands}
               ${unlinked}
             ORDER BY c.embedding <=> m.embedding
             LIMIT ${PER_SECTION}
          ) n
      ),
      best AS (
        SELECT DISTINCT ON (page_id) * FROM near ORDER BY page_id, distance
      )
      SELECT b.page_id AS id, ps.title, ps.kind, s.id AS space_id, s.slug, s.name AS space_name, 1 - b.distance AS similarity,
             b.from_heading, b.from_excerpt, b.heading, b.excerpt
        FROM best b
        JOIN page_search ps ON ps.page_id = b.page_id
        JOIN spaces s ON s.id = ps.space_id
       WHERE 1 - b.distance >= ${min}
       ORDER BY b.distance, b.page_id
       LIMIT ${limit}`)) as unknown as Row[]);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      space: { id: r.space_id, slug: r.slug, name: r.space_name },
      similarity: Number(r.similarity),
      from: r.from_heading === null || r.from_excerpt === null ? null : { heading: r.from_heading, excerpt: r.from_excerpt },
      to: { heading: r.heading, excerpt: r.excerpt },
    }));
  });

  /**
   * `page` mode, H18's: the page's sections averaged into one vector (its model's), then the organisation's sections
   * nearest it, read by the index alone (`near`: the organisation, the model and the caller's own exclusions are the
   * sections' own columns), and only then every check, in the outer part of the same statement. With the checks beside
   * the vector ordering Postgres left the index and measured every section instead (half a second at 1,700 pages).
   *
   * How the sections are read depends on how many the organisation has (`sections`, which only chooses the plan and
   * is never shown). No more than the widest look: all of them, measured exactly, which the planner does by itself
   * and which costs little at that size (a section's vector is read out of line, about 20 µs each). More: by the
   * index, through `library_nearest_sections` (0085), which leaves the planner no sort to choose for that one step:
   * it cannot see what measuring costs, and for a look of more than a couple of hundred would measure every section
   * and sort them (a quarter of a second at 13,500) rather than walk the index (tens of milliseconds). A walk visits
   * at most `hnsw.max_scan_tuples` sections (20,000 by default).
   *
   * A look the checks leave short is taken once more, wider (`PAGE_LOOKS`), only when it was full and its farthest
   * section still met the floor, so a wider one could find more; past the widest the answer is short, never wider.
   * Out of time for the wider look, the answer is the first look's pages.
   */
  async function asAWhole(tx: DbOrTx): Promise<Row[]> {
    const [own] = (await tx.execute(sql`
      SELECT avg(c.embedding)::text AS vector, c.model,
             (SELECT count(*) FROM page_chunks oc WHERE oc.organisation_id = ${viewer.organisationId} AND oc.model = c.model)::int AS sections
        FROM page_embeddings pe
        JOIN page_chunks c ON c.page_id = pe.page_id AND c.model = pe.model
       WHERE pe.page_id = ${pageId} AND pe.organisation_id = ${viewer.organisationId} AND pe.error IS NULL
         AND EXISTS (SELECT 1 FROM page_search ps WHERE ps.page_id = pe.page_id AND ${where})
       GROUP BY c.model
       LIMIT 1`)) as unknown as Array<{ vector: string | null; model: string; sections: number }>;
    if (!own?.vector) return [];
    const v = sql`${own.vector}::vector`;
    const byIndex = own.sections > WIDEST_LOOK;
    const leaveOut = sql.param([pageId, ...(opts.exclude ?? [])]);
    const nearest = (look: number) =>
      byIndex
        ? sql`SELECT n.page_id, n.distance, n.excerpt, n.heading FROM library_nearest_sections(${viewer.organisationId}, ${own.model}, ${v}, ${leaveOut}::text[], ${look}) n`
        : sql`SELECT c.page_id, c.embedding <=> ${v} AS distance, c.excerpt, c.heading
                FROM page_chunks c
               WHERE c.organisation_id = ${viewer.organisationId} AND c.model = ${own.model} AND c.page_id <> ALL(${leaveOut}::text[])
               ORDER BY c.embedding <=> ${v}
               LIMIT ${look}`;
    const lookAt = async (q: DbOrTx, look: number) => {
      await within();
      // `looked` is about sections the reader may not open, so it only decides whether to look again; it is never shown.
      return (await q.execute(sql`
        WITH near AS MATERIALIZED (${nearest(look)}),
        best AS (
          SELECT DISTINCT ON (c.page_id) c.page_id, c.distance, c.excerpt, c.heading
            FROM near c
            JOIN page_search ps ON ps.page_id = c.page_id
            JOIN spaces hs ON hs.id = ps.space_id AND hs.hybrid_search IS NOT FALSE
            JOIN pages p ON p.id = c.page_id
           WHERE ${where} ${inSpaces} ${linkable}
             AND ${stands}
             ${unlinked}
           ORDER BY c.page_id, c.distance
        ),
        shown AS (
          SELECT b.page_id AS id, ps.title, ps.kind, s.id AS space_id, s.slug, s.name AS space_name, b.distance, 1 - b.distance AS similarity,
                 NULL AS from_heading, NULL AS from_excerpt, b.heading, b.excerpt
            FROM best b
            JOIN page_search ps ON ps.page_id = b.page_id
            JOIN spaces s ON s.id = ps.space_id
           WHERE 1 - b.distance >= ${min}
           ORDER BY b.distance, b.page_id
           LIMIT ${limit}
        )
        SELECT shown.*, looked.more
          FROM (SELECT count(*) = ${look} AND 1 - max(distance) >= ${min} AS more FROM near) looked
          LEFT JOIN shown ON true
         ORDER BY shown.distance, shown.id`)) as unknown as Array<Omit<Row, "id"> & { id: string | null; more: boolean }>;
    };
    let rows: Row[] = [];
    for (const [i, look] of (byIndex ? PAGE_LOOKS : [WIDEST_LOOK]).entries()) {
      let answer: Awaited<ReturnType<typeof lookAt>>;
      if (i === 0) answer = await lookAt(tx, look);
      else {
        // A wider look is a second chance, in a savepoint of its own: out of time, it goes and the first look's pages stand.
        try {
          answer = await tx.transaction((wider) => lookAt(wider, look));
        } catch (e) {
          if (outOfTime(e)) break;
          throw e;
        }
      }
      rows = answer.filter((r): r is typeof r & { id: string } => r.id !== null);
      if (rows.length >= limit || !answer[0]?.more) break;
    }
    return rows;
  }
}
