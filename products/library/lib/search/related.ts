/**
 * The pages offered are narrowed by search's own `filtered()`, in the same statement. A page the viewer
 * cannot open is never named or counted. Accepted for speed: a short answer, or a slower one, can depend
 * on how many sections they cannot open sit near the page, which says nothing about which pages those are.
 * No model is called.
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

interface RelatedPage {
  id: string;
  title: string;
  kind: PageKind;
  space: { id: string; slug: string; name: string };
  /** How alike the page asked about and its best section are: cosine similarity, 0 to 1. */
  similarity: number;
  /** The section of it that matched best: its heading path and opening words. */
  to: { heading: string; excerpt: string };
}

export interface NearestOptions {
  /** At most this many, best first (default 5, at most `NEAREST_MAX`). */
  limit?: number;
  /** The least similarity a page is offered at (default the box's `LIBRARY_HYBRID_MIN_SIMILARITY`). */
  minSimilarity?: number;
  /** Its own space, or one open to the whole organisation, so every reader of the linking page reads it. */
  linkFrom?: string;
  /** Leave out these pages (a write's: the pages its text links already). */
  exclude?: string[];
  /** Leave out pages whose indexed version is credential-flagged, as an agent's search does. */
  withoutFlagged?: boolean;
  /** It throws `OutOfTime` once the caller's deadline has passed, and may set a `statement_timeout`. */
  within?: () => Promise<void>;
}

/** What `within` throws once the caller's deadline has passed. */
export class OutOfTime extends Error {}
/** SQLSTATE 57014: a statement cancelled, as a budget's `statement_timeout` cancels one. */
const QUERY_CANCELED = "57014";
/** Whether `e` is the caller's deadline: `within`'s `OutOfTime`, or a statement its `statement_timeout` cancelled. */
export const outOfTime = (e: unknown): boolean => e instanceof OutOfTime || driverErrorOf(e)?.code === QUERY_CANCELED;

const NEAREST_MAX = 20;

/** 0035 marks only a template's own page; the pages under it are its contents. */
const templatedPageIds = (organisationId: string): SQL => sql`(
  WITH RECURSIVE down AS (
    SELECT id FROM pages WHERE organisation_id = ${organisationId} AND template_scope IS NOT NULL
    UNION
    SELECT k.id FROM pages k JOIN down ON k.parent_id = down.id
  ) SELECT id FROM down)`;
/** A wider look is taken only when the checks left too few pages and the first look could have missed some. */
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
  const linkable = opts.linkFrom ? sql`AND ps.space_id IN ${spacesEveryReaderReads(viewer.organisationId, opts.linkFrom)}` : sql``;
  const stands = sql`p.rendition_of IS NULL AND p.key IS DISTINCT FROM ${INSTRUCTIONS_KEY} AND c.page_id NOT IN ${templatedPageIds(viewer.organisationId)}`;
  return db.transaction(async (tx) => {
    // HNSW keeps scanning past sections the filters drop until it has enough (pgvector 0.8's iterative scans).
    await within();
    await tx.execute(sql`SET LOCAL hnsw.ef_search = 200`);
    await tx.execute(sql`SET LOCAL hnsw.iterative_scan = relaxed_order`);
    await within();
    const rows = await asAWhole(tx);
    return rows.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      space: { id: r.space_id, slug: r.slug, name: r.space_name },
      similarity: Number(r.similarity),
      to: { heading: r.heading, excerpt: r.excerpt },
    }));
  });

  /**
   * The nearest sections are read by the index alone, and only then checked, in the outer part of the
   * statement: with the checks beside the vector ordering Postgres leaves the index and measures every
   * section. A small organisation is read whole. A larger one goes through `library_nearest_sections`, which
   * leaves the planner no sort to choose, since it cannot see what measuring costs.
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
           WHERE ${where} ${linkable}
             AND ${stands}
           ORDER BY c.page_id, c.distance
        ),
        shown AS (
          SELECT b.page_id AS id, ps.title, ps.kind, s.id AS space_id, s.slug, s.name AS space_name, b.distance, 1 - b.distance AS similarity,
                 b.heading, b.excerpt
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
