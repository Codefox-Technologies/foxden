/**
 * Full-text search (design §13.1) over titles, aliases, tags, headings, doc text and the text
 * extracted from files, in Postgres (`page_search`, 0006). Access is filtered in the query, through
 * `readableSpace`, so a page the reader cannot open is never shown or counted, and `total` is a count
 * of readable results only (§7.5). Title matches come first, then Postgres's rank (title and aliases
 * weigh most, then tags and headings, then the text) over at most `RANKED` matches. The last word
 * typed is also matched as a prefix, so a search finds "pricing" from "pric" while it is still being
 * typed.
 *
 * One page per document (H8, lib/pages/renditions.ts): a file marked a rendition of a doc (its PDF, its Word copy)
 * is folded into that doc, which is the one hit, named with its renditions (`renditions`), whichever of them matched,
 * so a document is found once and by the words of any of its formats. A rendition folds only into a doc that is
 * itself a page the search may show (readable, live, through the same filters), so a reader who cannot open the doc
 * finds the file alone, never the doc's title or words; and a doc names only renditions its reader can open.
 *
 * And the `[[` picker's half (`searchPages`): readable pages by title or alias, for the editor.
 */
import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { linkable } from "@/lib/links/parse";
import { readableSpaceIds, type LinkEnd } from "@/lib/links/queries";
import { renditionsOf, type RenditionRef } from "@/lib/pages/renditions";
import type { Viewer } from "@/lib/spaces/access";
import { HIT_END, HIT_START } from "./index";

export interface SearchFilters {
  spaceId?: string;
  /** A page: it and everything under it. */
  branchId?: string;
  kind?: PageKind;
  /** Someone who wrote any version of the page (as of the last one indexed). */
  authorId?: string;
  /** A frontmatter tag. */
  tag?: string;
  /** Last changed on or after. */
  changedAfter?: Date;
  /** Last changed before. */
  changedBefore?: Date;
  /** true: only pages marked as templates (0035, §7.2); false: only pages that are not. */
  template?: boolean;
  /** Front matter properties (0069), as `propertyFilter` reads them: every key, with any of its values. */
  properties?: Record<string, string[]>;
}

/** A run of a snippet: `hit` where it matched the search. */
export interface SnippetPart {
  text: string;
  hit: boolean;
}

export interface SearchHit extends LinkEnd {
  snippet: SnippetPart[];
  changedAt: Date;
  titleMatch: boolean;
  /** The doc's renditions the reader can open (H8), present when it has any: its PDF, its Word copy. */
  renditions?: RenditionRef[];
}

/** A file whose title matched but whose text could not be read, so its contents were not searched (§13.1). */
export interface NotSearchable extends LinkEnd {
  reason: string;
}

export interface SearchResults {
  /** Every readable match, however many are shown. */
  total: number;
  hits: SearchHit[];
  notSearchable: NotSearchable[];
}

/** How many results one search shows at first, and how many more each "Show more" adds (the search page). */
export const SEARCH_LIMIT = 50;

/** The search as typed, split: what websearch syntax reads, and the last word to match as a prefix. */
export function queryParts(raw: string): { words: string; prefix: string | null } {
  const text = raw.trim().slice(0, 500);
  const last = /(^|[\s(])([\p{L}\p{N}]{2,})$/u.exec(text);
  if (!last || (text.match(/"/g) ?? []).length % 2 === 1) return { words: text, prefix: null };
  return { words: text.slice(0, last.index + last[1]!.length), prefix: last[2]! };
}

/** The most of a question's words an any-word search ORs together. */
export const ANY_WORDS = 32;

/**
 * A question's words for an any-word search (Ask, §13.2): letters and digits only, so none is read as an operator,
 * each once, at most `ANY_WORDS` of them. "or" is websearch's operator, and a stop word besides.
 */
export function anyWords(raw: string): string[] {
  const words = new Set<string>();
  for (const w of raw.slice(0, 500).toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) ?? []) if (w !== "or") words.add(w);
  return [...words].slice(0, ANY_WORDS);
}

export function tsquery(raw: string, match: "all" | "any" = "all"): SQL | null {
  if (match === "any") {
    const words = anyWords(raw);
    return words.length ? sql`websearch_to_tsquery('english', ${words.join(" or ")})` : null;
  }
  const { words, prefix } = queryParts(raw);
  if (!words.trim() && !prefix) return null;
  const web = sql`websearch_to_tsquery('english', ${words})`;
  // The prefix is letters and digits only, so it cannot be read as to_tsquery's operators.
  return prefix ? sql`(${web} && to_tsquery('english', ${`${prefix}:*`}))` : web;
}

/**
 * Which pages a search may consider: the viewer's readable, untrashed pages, narrowed by the filters.
 * `withoutFlagged` also leaves out every page whose indexed version is credential-flagged (§16.4: an
 * agent identity never reads one, and a match or a snippet is a read), so neither its hits nor its
 * count can say what a flagged version holds. `askReads` keeps only spaces Ask may read (0039's
 * `spaces.ask_reads`, its managers' switch). Hybrid search (lib/search/hybrid.ts) narrows its vectors with exactly
 * this, so meaning reaches no page that keywords could not.
 */
export function filtered(viewer: Viewer, f: SearchFilters, { withoutFlagged = false, askReads = false }: { withoutFlagged?: boolean; askReads?: boolean } = {}): SQL {
  const parts: SQL[] = [
    sql`ps.organisation_id = ${viewer.organisationId}`,
    sql`NOT ps.trashed`,
    sql`ps.space_id IN ${readableSpaceIds(viewer)}`,
  ];
  if (withoutFlagged) {
    parts.push(sql`NOT EXISTS (SELECT 1 FROM versions fv WHERE fv.page_id = ps.page_id AND fv.number = ps.version AND fv.credential_flagged)`);
  }
  if (askReads) parts.push(sql`ps.space_id IN (SELECT id FROM spaces WHERE organisation_id = ${viewer.organisationId} AND ask_reads)`);
  if (f.spaceId) parts.push(sql`ps.space_id = ${f.spaceId}`);
  if (f.kind) parts.push(sql`ps.kind = ${f.kind}`);
  if (f.branchId) {
    parts.push(sql`ps.page_id IN (
      WITH RECURSIVE down AS (
        SELECT id FROM pages WHERE id = ${f.branchId} AND organisation_id = ${viewer.organisationId}
        UNION ALL
        SELECT c.id FROM pages c JOIN down ON c.parent_id = down.id
      ) SELECT id FROM down)`);
  }
  if (f.authorId) parts.push(sql`ps.author_ids @> ARRAY[${f.authorId}]::text[]`);
  if (f.tag) parts.push(sql`ps.tags @> ARRAY[${f.tag.replace(/^#/, "").toLowerCase()}]::text[]`);
  if (f.changedAfter) parts.push(sql`ps.changed_at >= ${f.changedAfter.toISOString()}`);
  if (f.changedBefore) parts.push(sql`ps.changed_at < ${f.changedBefore.toISOString()}`);
  if (f.template !== undefined) {
    const marked = sql`EXISTS (SELECT 1 FROM pages tp WHERE tp.id = ps.page_id AND tp.template_scope IS NOT NULL)`;
    parts.push(f.template ? marked : sql`NOT ${marked}`);
  }
  for (const [key, values] of Object.entries(f.properties ?? {})) parts.push(propertyMatch(key, values));
  return sql.join(parts, sql` AND `);
}

/**
 * The page a match at `at` is answered as (H8): the doc it is a rendition of, when that doc is itself a page this
 * search may show (`where`, the same `filtered()`), else the page itself.
 */
export function foldedInto(where: SQL, at: SQL): SQL {
  return sql`COALESCE((SELECT rp.rendition_of FROM pages rp WHERE rp.id = ${at} AND rp.rendition_of IS NOT NULL
    AND EXISTS (SELECT 1 FROM page_search ps WHERE ps.page_id = rp.rendition_of AND ${where})), ${at})`;
}

/** Each hit with the renditions its reader can open (H8), as many as `withoutFlagged` lets them be told of. */
export async function withRenditions<H extends LinkEnd & { renditions?: RenditionRef[] }>(db: DbOrTx, viewer: Viewer, hits: H[], withoutFlagged: boolean): Promise<H[]> {
  const docs = hits.filter((h) => h.kind === "doc").map((h) => h.id);
  const of = await renditionsOf(db, viewer, docs, { withoutFlagged });
  return hits.map((h) => (of.has(h.id) ? { ...h, renditions: of.get(h.id)! } : h));
}

/** A page whose indexed front matter (0069) has `key` with any of `values`: containment, which the GIN index answers. */
export function propertyMatch(key: string, values: string[], at: SQL = sql`ps.properties`): SQL {
  return sql`(${sql.join(values.map((v) => sql`${at} @> ${JSON.stringify({ [key]: [v] })}::jsonb`), sql` OR `)})`;
}

/**
 * How many matches are ranked by relevance. Below it the order is exact; a word on more pages than
 * this (one most pages use) ranks the most recently changed of them, title matches first, since
 * reading every match's text to rank it is what took a common word past the budget (§15.4).
 */
export const RANKED = 1000;

const HEADLINE = `StartSel=${HIT_START}, StopSel=${HIT_END}, MaxWords=24, MinWords=10, MaxFragments=1, FragmentDelimiter=" … "`;

/** `ts_headline`'s marked text as runs. */
export function snippetParts(marked: string): SnippetPart[] {
  const parts: SnippetPart[] = [];
  for (const [i, piece] of marked.split(new RegExp(`[${HIT_START}${HIT_END}]`)).entries()) {
    if (piece) parts.push({ text: piece, hit: i % 2 === 1 });
  }
  return parts;
}

interface HitRow {
  id: string;
  title: string;
  kind: PageKind;
  space_id: string;
  slug: string;
  space_name: string;
}

const linkEnd = (r: HitRow): LinkEnd => ({ id: r.id, title: r.title, kind: r.kind, space: { id: r.space_id, slug: r.slug, name: r.space_name } });

/**
 * Readable pages matching `text`, best first, at most `limit` of them (`SEARCH_LIMIT` unless asked for more, never
 * past the `RANKED` that are ranked), with the count of all. Every word must match, unless `match` is `"any"` (Ask's: a
 * question's words, any of which may match, the pages holding more of them ranked higher).
 */
export async function search(
  db: DbOrTx,
  viewer: Viewer,
  text: string,
  filters: SearchFilters = {},
  opts: { limit?: number; withoutFlagged?: boolean; match?: "all" | "any"; askReads?: boolean } = {},
): Promise<SearchResults> {
  const q = tsquery(text, opts.match);
  if (!q) return { total: 0, hits: [], notSearchable: [] };
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? SEARCH_LIMIT), 1), RANKED);
  const where = filtered(viewer, filters, opts);

  return db.transaction(async (tx) => {
    // A word on most pages makes the planner scan the table, which reads (and decompresses) every
    // page's whole document to test it; the GIN index answers the same question without opening one.
    await tx.execute(sql`SET LOCAL enable_seqscan = off`);
    // Each match is answered as its page, or as the doc it is a rendition of (`foldedInto`): one hit a document, ranked
    // by its best match, its snippet from the doc when the doc matched, else from the rendition that did.
    const hits = (await tx.execute(sql`
      WITH q AS (SELECT ${q} AS q),
      found AS MATERIALIZED (
        SELECT ps.page_id AS member, ps.changed_at, ps.title_document @@ q.q AS title_match, ${foldedInto(where, sql`ps.page_id`)} AS page_id
          FROM page_search ps CROSS JOIN q
         WHERE ps.document @@ q.q AND ps.unsearchable IS NULL AND ${where}
      ),
      matches AS MATERIALIZED (
        SELECT page_id, max(changed_at) AS changed_at, bool_or(title_match) AS title_match, array_agg(member ORDER BY member = page_id DESC, member) AS members
          FROM found GROUP BY page_id
      ),
      ranked AS (
        SELECT m.*, (SELECT max(ts_rank(mps.document, q.q)) FROM page_search mps WHERE mps.page_id = ANY(m.members)) AS rank
          FROM (SELECT * FROM matches ORDER BY title_match DESC, changed_at DESC LIMIT ${RANKED}) m CROSS JOIN q
         ORDER BY m.title_match DESC, rank DESC, m.page_id
         LIMIT ${limit}
      )
      SELECT ps.page_id AS id, ps.title, ps.kind, s.id AS space_id, s.slug, s.name AS space_name, ps.changed_at, r.title_match,
             ts_headline('english', left(sn.body, 50000), q.q, ${HEADLINE}) AS snippet,
             (SELECT count(*) FROM matches) AS total
        FROM ranked r
        JOIN page_search ps ON ps.page_id = r.page_id
        JOIN page_search sn ON sn.page_id = r.members[1]
        JOIN spaces s ON s.id = ps.space_id
        CROSS JOIN q
       ORDER BY r.title_match DESC, r.rank DESC, r.page_id`)) as unknown as Array<
      HitRow & { changed_at: string | Date; title_match: boolean; total: string | number; snippet: string }
    >;

    const unsearchable = (await tx.execute(sql`
      WITH q AS (SELECT ${q} AS q)
      SELECT ps.page_id AS id, ps.title, ps.kind, s.id AS space_id, s.slug, s.name AS space_name, ps.unsearchable AS reason,
             ${foldedInto(where, sql`ps.page_id`)} AS folded_into
        FROM page_search ps
        JOIN spaces s ON s.id = ps.space_id
        CROSS JOIN q
       WHERE ps.unsearchable IS NOT NULL AND ps.title_document @@ q.q AND ${where}
       ORDER BY lower(ps.title), ps.page_id
       LIMIT ${limit}`)) as unknown as Array<HitRow & { reason: string; folded_into: string }>;

    // A rendition whose text could not be read is not listed beside its doc when the doc is a hit: the doc carries it.
    const shown = new Set(hits.map((r) => r.id));
    return {
      total: hits.length ? Number(hits[0]!.total) : 0,
      hits: await withRenditions(
        tx,
        viewer,
        hits.map((r) => ({ ...linkEnd(r), snippet: snippetParts(r.snippet), changedAt: new Date(r.changed_at), titleMatch: r.title_match })),
        !!opts.withoutFlagged,
      ),
      notSearchable: unsearchable.filter((r) => r.folded_into === r.id || !shown.has(r.folded_into)).map((r) => ({ ...linkEnd(r), reason: r.reason })),
    };
  });
}

/** What the `[[` picker offers: `target` is what goes between the brackets, a space prefix when the page is elsewhere. */
export interface PageOption extends LinkEnd {
  target: string;
}

/** How many pages the picker is offered at once. */
export const PICKER_LIMIT = 20;

/**
 * Readable pages whose title or an alias holds `query` (any case), for the `[[` picker: the space
 * the link is written in first (`fromSpaceId`), then titles that start with it, then the shortest.
 * A title a `[[link]]` cannot name (one holding `#`, `|` or brackets) is not offered.
 */
export async function searchPages(db: DbOrTx, viewer: Viewer, query: string, opts: { fromSpaceId?: string | null } = {}): Promise<PageOption[]> {
  const needle = query.trim().toLowerCase().slice(0, 200).replace(/[\\%_]/g, (c) => `\\${c}`);
  const from = opts.fromSpaceId ?? null;
  const rows = (await db.execute(sql`
    SELECT p.id, p.title, p.kind, s.id AS space_id, s.slug, s.name AS space_name
      FROM pages p
      JOIN spaces s ON s.id = p.space_id
     WHERE p.organisation_id = ${viewer.organisationId} AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
       AND (lower(p.title) LIKE ${`%${needle}%`} OR (p.aliases <> '{}' AND EXISTS (SELECT 1 FROM unnest(p.aliases) a WHERE lower(a) LIKE ${`%${needle}%`})))
     ORDER BY p.space_id = ${from} DESC NULLS LAST, lower(p.title) LIKE ${`${needle}%`} DESC, length(p.title), lower(p.title), p.id
     LIMIT ${PICKER_LIMIT * 2}`)) as unknown as HitRow[];
  return rows
    .filter((r) => linkable(r.title))
    .slice(0, PICKER_LIMIT)
    .map((r) => ({ ...linkEnd(r), target: r.space_id === from ? r.title : `${r.slug}:${r.title}` }));
}

/** How many pages Ctrl K is sent for a name typed; it ranks them as it ranks its own rows and shows the best few. */
export const NAMED_LIMIT = 24;

/**
 * Ctrl K's pages by name, asked as a person types (no screen carries every page they can read): readable live pages in
 * spaces that are not archived, whose title holds every word typed, any case and in any order, best first (the title
 * starting with what was typed, then the shortest). Unlike the `[[` picker's, a title no link can name is found too.
 */
export async function pagesTitled(db: DbOrTx, viewer: Viewer, query: string, limit = NAMED_LIMIT): Promise<LinkEnd[]> {
  const like = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);
  const typed = query.trim().toLowerCase().slice(0, 200);
  const words = [...new Set(typed.split(/\s+/).filter(Boolean))].slice(0, 8);
  if (!words.length) return [];
  const rows = (await db.execute(sql`
    SELECT p.id, p.title, p.kind, s.id AS space_id, s.slug, s.name AS space_name
      FROM pages p
      JOIN spaces s ON s.id = p.space_id
     WHERE p.organisation_id = ${viewer.organisationId} AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
       AND ${sql.join(
         words.map((w) => sql`lower(p.title) LIKE ${`%${like(w)}%`}`),
         sql` AND `,
       )}
     ORDER BY lower(p.title) LIKE ${`${like(typed)}%`} DESC, length(p.title), lower(p.title), p.id
     LIMIT ${limit}`)) as unknown as HitRow[];
  return rows.map(linkEnd);
}
