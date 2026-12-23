/**
 * Every page named here is one the viewer can read and that is not in the trash: a link to or from
 * anything else is left out, never counted, and never changes what else is said. A page they cannot read
 * is answered as a missing one, with null.
 */
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { env } from "@/lib/config/env";
import type { DbOrTx } from "@/lib/db/client";
import { links, spaces, type PageKind } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { activeSpace, type Viewer } from "@/lib/spaces/access";
import { closedTargets } from "./closed";
import { pageAddress } from "./href";

/**
 * `activeSpace` is the rule: an archived space is out of search, feeds and suggestions that ask this,
 * though its pages still open.
 */
export const readableSpaceIds = (viewer: Viewer): SQL => sql`(SELECT ${spaces.id} FROM ${spaces} WHERE ${activeSpace(viewer)})`;

/**
 * Whether a link in a page of `fromSpaceId` may name a page of the space `to` without telling anyone what
 * they cannot read: only in the same space, or one open to the whole organisation. A rename's rewrite and
 * every link a write is told to make hold to it.
 */
export const everyReaderReads = (to: { id: string; visibility: string }, fromSpaceId: string): boolean => to.id === fromSpaceId || to.visibility === "org";

/** `everyReaderReads` as a subquery: the spaces of `organisationId` a link from a page of `fromSpaceId` may name. */
export const spacesEveryReaderReads = (organisationId: string, fromSpaceId: string): SQL =>
  sql`(SELECT ${spaces.id} FROM ${spaces} WHERE ${spaces.organisationId} = ${organisationId} AND (${spaces.id} = ${fromSpaceId} OR ${spaces.visibility} = 'org'))`;

export interface LinkEnd {
  id: string;
  title: string;
  kind: PageKind;
  space: { id: string; slug: string; name: string };
}

/** Why two pages are linked: the link's type (a typed link's property), its sentence and heading, and the heading it points at. */
export interface LinkContext {
  type: string | null;
  context: string;
  heading: string | null;
  anchor: string | null;
}

export interface Backlink extends LinkContext {
  from: LinkEnd;
}

interface EndRow {
  id: string;
  title: string;
  kind: PageKind;
  space_id: string;
  slug: string;
  space_name: string;
}

const end = (r: EndRow): LinkEnd => ({ id: r.id, title: r.title, kind: r.kind, space: { id: r.space_id, slug: r.slug, name: r.space_name } });
const why = (r: { link_type: string | null; context: string; heading: string | null; target_anchor: string | null }): LinkContext => ({
  type: r.link_type,
  context: r.context,
  heading: r.heading,
  anchor: r.target_anchor,
});

async function readableLivePage(db: DbOrTx, viewer: Viewer, pageId: string) {
  const page = await getPage(db, viewer, pageId);
  return page && !page.trashedAt ? page : null;
}

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/**
 * A link's context is left out where its sentence, or the heading over it, also holds a link this reader
 * may not follow: the other page's name is among the words. A sentence too long to keep whole is cut
 * around each link, so any cut one under the same heading is taken for the same.
 */
async function closedSentences(db: DbOrTx, viewer: Viewer, fromPageIds: string[]): Promise<(r: { id: string; context: string; heading: string | null }) => { context?: string; heading?: null }> {
  if (!fromPageIds.length) return () => ({});
  const others = await db.select({ page: links.fromPageId, target: links.target, context: links.context, heading: links.heading }).from(links).where(and(eq(links.organisationId, viewer.organisationId), inArray(links.fromPageId, fromPageIds)));
  const origin = new URL(env().BASE_URL).origin;
  const asked = others.map((o) => ({ ...o, asked: pageAddress(o.target, origin) ?? o.target }));
  const closed = new Set(await closedTargets(db, viewer, asked.map((o) => o.asked)));
  const shut = asked.filter((o) => closed.has(o.asked));
  const cut = (context: string) => context.startsWith("…") || context.endsWith("…");
  const whole = (context: string) => context.replace(/^…|…$/g, "").trim();
  // A link whose own words hold a full stop is kept with every sentence it runs through, so two contexts are compared
  // sentence by sentence, never as one string.
  const parts = (context: string) => [...sentences.segment(context)].map((x) => x.segment.trim()).filter(Boolean);
  const same = (a: string, b: string) => (cut(a) && cut(b)) || whole(a).includes(whole(b)) || whole(b).includes(whole(a)) || parts(a).some((p) => parts(b).includes(p));
  const headings = new Set(shut.filter((o) => o.heading?.includes(whole(o.context))).map((o) => JSON.stringify([o.page, o.heading])));
  return (r) => ({
    ...(shut.some((o) => o.page === r.id && o.heading === r.heading && same(o.context, r.context)) ? { context: "" } : {}),
    ...(headings.has(JSON.stringify([r.id, r.heading])) ? { heading: null } : {}),
  });
}

/** "Linked from": every link to the page from a page the viewer can read, typed links first. Null when the page is missing or unreadable. */
export async function backlinks(db: DbOrTx, viewer: Viewer, pageId: string): Promise<Backlink[] | null> {
  if (!(await getPage(db, viewer, pageId))) return null;
  const rows = (await db.execute(sql`
    SELECT fp.id, fp.title, fp.kind, s.id AS space_id, s.slug, s.name AS space_name, l.link_type, l.context, l.heading, l.target_anchor
      FROM links l
      JOIN pages fp ON fp.id = l.from_page_id
      JOIN spaces s ON s.id = fp.space_id
     WHERE l.organisation_id = ${viewer.organisationId} AND l.to_page_id = ${pageId} AND l.from_page_id <> ${pageId}
       AND fp.trashed_at IS NULL AND fp.space_id IN ${readableSpaceIds(viewer)}
     ORDER BY l.link_type IS NULL, lower(fp.title), fp.id, l.ordinal`)) as unknown as Array<EndRow & Parameters<typeof why>[0]>;
  const shut = await closedSentences(db, viewer, [...new Set(rows.map((r) => r.id))]);
  return rows.map((r) => ({ from: end(r), ...why({ ...r, ...shut(r) }) }));
}

/** The most `related` returns in one call, and how far it walks. */
export const RELATED_MAX_PAGES = 200;
export const RELATED_MAX_DEPTH = 2;

export interface RelatedPage extends LinkEnd {
  depth: 1 | 2;
}

interface RelatedEdge extends LinkContext {
  from: string;
  to: string;
}

export interface Related {
  page: LinkEnd;
  pages: RelatedPage[];
  edges: RelatedEdge[];
  /** True when the neighbourhood had more pages than `limit`: the best connected were kept. */
  truncated: boolean;
}

/**
 * One or two steps out, 200 pages at most. A step goes only through pages the viewer can read. Nearer
 * pages come first, then those with the most links to what is already found. Null when the page is
 * missing, trashed or unreadable.
 */
export async function related(db: DbOrTx, viewer: Viewer, pageId: string, opts: { depth?: 1 | 2; limit?: number } = {}): Promise<Related | null> {
  const root = await readableLivePage(db, viewer, pageId);
  if (!root) return null;
  const depth = Math.min(Math.max(opts.depth ?? 1, 1), RELATED_MAX_DEPTH) as 1 | 2;
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? RELATED_MAX_PAGES), 1), RELATED_MAX_PAGES);
  const rootEnd: LinkEnd = { id: root.id, title: root.title, kind: root.kind, space: { id: root.space.id, slug: root.space.slug, name: root.space.name } };

  const found = new Map<string, RelatedPage | LinkEnd>([[root.id, rootEnd]]);
  const edges = new Map<string, RelatedEdge>();
  let frontier = [root.id];
  let truncated = false;
  for (let step = 1; step <= depth && frontier.length; step++) {
    const rows = (await db.execute(sql`
      SELECT l.from_page_id, l.ordinal, l.to_page_id, l.link_type, l.context, l.heading, l.target_anchor,
             o.id, o.title, o.kind, s.id AS space_id, s.slug, s.name AS space_name
        FROM links l
        JOIN pages o ON o.id = CASE WHEN l.from_page_id = ANY(${sql.param(frontier)}::text[]) THEN l.to_page_id ELSE l.from_page_id END
        JOIN spaces s ON s.id = o.space_id
       WHERE l.organisation_id = ${viewer.organisationId}
         AND (l.from_page_id = ANY(${sql.param(frontier)}::text[]) OR l.to_page_id = ANY(${sql.param(frontier)}::text[]))
         AND l.to_page_id IS NOT NULL AND l.from_page_id <> l.to_page_id
         AND o.trashed_at IS NULL AND o.space_id IN ${readableSpaceIds(viewer)}`)) as unknown as Array<
      EndRow & Parameters<typeof why>[0] & { from_page_id: string; ordinal: number; to_page_id: string }
    >;
    const fresh = new Map<string, { end: LinkEnd; links: number }>();
    for (const r of rows) {
      if (found.has(r.id)) continue;
      const seen = fresh.get(r.id) ?? { end: end(r), links: 0 };
      seen.links++;
      fresh.set(r.id, seen);
    }
    const ranked = [...fresh.values()].sort((a, b) => b.links - a.links || a.end.title.localeCompare(b.end.title) || a.end.id.localeCompare(b.end.id));
    const room = limit - (found.size - 1);
    if (ranked.length > room) truncated = true;
    const kept = ranked.slice(0, room);
    for (const k of kept) found.set(k.end.id, { ...k.end, depth: step as 1 | 2 });
    for (const r of rows) {
      if (found.has(r.from_page_id) && found.has(r.to_page_id)) {
        edges.set(`${r.from_page_id}:${r.ordinal}`, { from: r.from_page_id, to: r.to_page_id, ...why(r) });
      }
    }
    frontier = kept.map((k) => k.end.id);
  }
  return { page: rootEnd, pages: [...found.values()].filter((p): p is RelatedPage => "depth" in p), edges: [...edges.values()], truncated };
}

