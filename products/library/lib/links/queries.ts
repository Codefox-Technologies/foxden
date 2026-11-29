/**
 * What the links index answers (design §7.3, §7.4), for the page view now and for MCP and the graph
 * later: backlinks, a page's neighbourhood (`related`), unresolved links, and change impact. Every
 * function takes the viewer, and every page it names is one they can read and that is not in the
 * trash (§7.5): a link to or from anything else is left out, never counted, and never changes what
 * else is said. A page they cannot read is answered as a missing one, with null.
 */
import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { spaces, type PageKind } from "@/lib/db/schema";
import { getPage } from "@/lib/pages/queries";
import { activeSpace, canEditPages, getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";

/**
 * The ids of every space the viewer can read and browse, as a subquery (`activeSpace`, the one rule): an archived
 * space (0094) is out of the graph, search, feeds and suggestions that ask this, though its pages still open.
 */
export const readableSpaceIds = (viewer: Viewer): SQL => sql`(SELECT ${spaces.id} FROM ${spaces} WHERE ${activeSpace(viewer)})`;

/**
 * Whether a link written in a page of the space `fromSpaceId` may name a page of the space `to` without telling anyone
 * what they cannot read (design §7.3, narrowed for §7.5): only where every reader of the linking page can read the page
 * named, that is in the same space, or in one open to the whole organisation. Anywhere else the link would tell the
 * linking page's readers that the page exists and what it is called. A rename's rewrite holds to it
 * (lib/links/rename.ts), and so does every link a write is told to make or makes for itself (H18: its mentions,
 * lib/graph/suggestions.ts, and its pages near in meaning, lib/search/nearest-pages.ts).
 */
export const everyReaderReads = (to: { id: string; visibility: string }, fromSpaceId: string): boolean => to.id === fromSpaceId || to.visibility === "org";

/** `everyReaderReads` as a subquery: the spaces of `organisationId` a link from a page of `fromSpaceId` may name. */
export const spacesEveryReaderReads = (organisationId: string, fromSpaceId: string): SQL =>
  sql`(SELECT ${spaces.id} FROM ${spaces} WHERE ${spaces.organisationId} = ${organisationId} AND (${spaces.id} = ${fromSpaceId} OR ${spaces.visibility} = 'org'))`;

/** A page at one end of a link. */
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
  return rows.map((r) => ({ from: end(r), ...why(r) }));
}

export interface ImpactedPage {
  page: LinkEnd;
  /** Whether the viewer may edit it, and so propose or make the update. */
  canEdit: boolean;
  links: LinkContext[];
}

/**
 * Change impact (§7.4): the pages linking to this one, which may now be wrong, each once with every
 * link it makes and whether the viewer can edit it. Null when the page is missing or unreadable.
 */
export async function changeImpact(db: DbOrTx, viewer: Viewer, pageId: string): Promise<{ page: LinkEnd; linkedFrom: ImpactedPage[] } | null> {
  const page = await getPage(db, viewer, pageId);
  if (!page) return null;
  const [links, readable] = await Promise.all([backlinks(db, viewer, pageId), listSpaces(db, viewer)]);
  const editable = new Set(readable.filter(canEditPages).map((s) => s.id));
  const byPage = new Map<string, ImpactedPage>();
  for (const { from, ...link } of links ?? []) {
    const entry = byPage.get(from.id) ?? { page: from, canEdit: editable.has(from.space.id), links: [] };
    entry.links.push(link);
    byPage.set(from.id, entry);
  }
  return { page: { id: page.id, title: page.title, kind: page.kind, space: { id: page.space.id, slug: page.space.slug, name: page.space.name } }, linkedFrom: [...byPage.values()] };
}

/** The most `related` returns in one call, and how far it walks (§15.4). */
export const RELATED_MAX_PAGES = 200;
export const RELATED_MAX_DEPTH = 2;

export interface RelatedPage extends LinkEnd {
  /** Steps from the page asked about. */
  depth: 1 | 2;
}

export interface RelatedEdge extends LinkContext {
  /** The page the link is written in. */
  from: string;
  to: string;
}

export interface Related {
  page: LinkEnd;
  pages: RelatedPage[];
  /** Every link found between the page and its neighbours, typed where the link is typed, each with its context. */
  edges: RelatedEdge[];
  /** True when the neighbourhood had more pages than `limit`: the best connected were kept. */
  truncated: boolean;
}

/**
 * A page's neighbourhood (§7.4): its links and backlinks, one or two steps out, at most `limit`
 * pages (200 at most). A step goes only through pages the viewer can read, so a path through a page
 * they cannot read is not walked either. Nearer pages come first; within a step, the pages with the
 * most links to what is already found. Null when the page is missing, trashed or unreadable.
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

export interface UnresolvedLink {
  /** As first written. */
  title: string;
  /** Where the page would be made: the space the link names. */
  space: { id: string; slug: string; name: string };
  /** Whether the viewer may make it there. */
  canCreate: boolean;
  from: Array<{ page: LinkEnd; context: string; heading: string | null }>;
}

/**
 * Links written in a space's pages to pages that do not exist yet, or are in the trash (§7.3), each
 * with the pages that make it, for "one click to create". A link into a space the viewer cannot read
 * is never listed, whether or not its page exists there, so the list cannot tell them that (§7.5).
 * Null when the space is missing or unreadable.
 */
export async function unresolvedLinks(db: DbOrTx, viewer: Viewer, spaceId: string): Promise<UnresolvedLink[] | null> {
  if (!(await getSpace(db, viewer, { id: spaceId }))) return null;
  const rows = (await db.execute(sql`
    SELECT l.target_title, ts.id AS target_space_id, ts.slug AS target_slug, ts.name AS target_name, l.context, l.heading,
           fp.id, fp.title, fp.kind, s.id AS space_id, s.slug, s.name AS space_name
      FROM links l
      JOIN pages fp ON fp.id = l.from_page_id
      JOIN spaces s ON s.id = fp.space_id
      JOIN spaces ts ON ts.id = l.target_space_id
     WHERE l.organisation_id = ${viewer.organisationId} AND fp.space_id = ${spaceId} AND fp.trashed_at IS NULL
       AND l.target_title IS NOT NULL AND l.target_space_id IN ${readableSpaceIds(viewer)}
       AND (l.to_page_id IS NULL OR EXISTS (SELECT 1 FROM pages t WHERE t.id = l.to_page_id AND t.trashed_at IS NOT NULL))
     ORDER BY lower(l.target_title), lower(fp.title), fp.id, l.ordinal`)) as unknown as Array<
    EndRow & { target_title: string; target_space_id: string; target_slug: string; target_name: string; context: string; heading: string | null }
  >;
  const editable = new Set((await listSpaces(db, viewer)).filter(canEditPages).map((s) => s.id));
  const out = new Map<string, UnresolvedLink>();
  for (const r of rows) {
    const k = `${r.target_space_id}\n${r.target_title.toLowerCase()}`;
    const entry = out.get(k) ?? {
      title: r.target_title,
      space: { id: r.target_space_id, slug: r.target_slug, name: r.target_name },
      canCreate: editable.has(r.target_space_id),
      from: [],
    };
    entry.from.push({ page: end(r), context: r.context, heading: r.heading });
    out.set(k, entry);
  }
  return [...out.values()];
}
