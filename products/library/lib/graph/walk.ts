/**
 * How an agent walks the graph (design §7.4, §12): beside `related` (a page's neighbourhood) and
 * `backlinks` (what a change may make wrong), two reads an agent needs to find its way round a
 * company's pages rather than search them again:
 *
 * - `pathBetween`: how two pages are connected, the shortest chain of links between them either way,
 *   each hop with the sentence it sits in, so "how does this proposal connect to that price book?" is
 *   one call.
 * - `graphMap`: the shape of a space, a branch of one, or everything the reader can open: its hubs (the
 *   most linked pages), the pages nothing links to, its branches and the links between them, and the
 *   typed links it holds. Where to start reading, and what is cut off.
 *
 * Both walk only pages the viewer can read that are not in the trash, so a chain never passes through
 * a page they cannot open and no count includes one (§7.5).
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { readableSpaceIds, type LinkContext, type LinkEnd } from "@/lib/links/queries";
import { getPage } from "@/lib/pages/queries";
import { getSpace, listSpaces, type Viewer } from "@/lib/spaces/access";

/** The most hops `pathBetween` looks through, and the most pages either side may reach before it stops. */
export const PATH_MAX_STEPS = 6;
const PATH_MAX_REACHED = 20_000;

interface LinkRow {
  from_page_id: string;
  to_page_id: string;
  link_type: string | null;
  context: string;
  heading: string | null;
  target_anchor: string | null;
}

/** Every link from or to the frontier whose other end is a live page the viewer can read. */
async function linksAround(db: DbOrTx, viewer: Viewer, frontier: string[]): Promise<LinkRow[]> {
  return (await db.execute(sql`
    SELECT l.from_page_id, l.to_page_id, l.link_type, l.context, l.heading, l.target_anchor
      FROM links l
      JOIN pages o ON o.id = CASE WHEN l.from_page_id = ANY(${sql.param(frontier)}::text[]) THEN l.to_page_id ELSE l.from_page_id END
     WHERE l.organisation_id = ${viewer.organisationId}
       AND (l.from_page_id = ANY(${sql.param(frontier)}::text[]) OR l.to_page_id = ANY(${sql.param(frontier)}::text[]))
       AND l.to_page_id IS NOT NULL AND l.from_page_id <> l.to_page_id
       AND o.trashed_at IS NULL AND o.space_id IN ${readableSpaceIds(viewer)}
     ORDER BY l.link_type IS NULL, l.from_page_id, l.ordinal`)) as unknown as LinkRow[];
}

const endOf = (p: { id: string; title: string; kind: PageKind; space: { id: string; slug: string; name: string } }): LinkEnd => ({
  id: p.id,
  title: p.title,
  kind: p.kind,
  space: { id: p.space.id, slug: p.space.slug, name: p.space.name },
});

export interface PathHop extends LinkContext {
  /** The page the link is written in, and the page it names: a hop may run against the link. */
  from: string;
  to: string;
}

export type PathResult =
  | { found: true; pages: LinkEnd[]; hops: PathHop[] }
  | { found: false; reason: "too-far" | "not-connected"; steps: number };

/**
 * The shortest chain of links between two pages, followed in either direction (a link is a
 * connection whichever page it is written in), typed links preferred where two chains are as short.
 * Null when either page is missing, trashed or unreadable.
 */
export async function pathBetween(db: DbOrTx, viewer: Viewer, fromId: string, toId: string, opts: { maxSteps?: number } = {}): Promise<PathResult | null> {
  const [a, b] = await Promise.all([getPage(db, viewer, fromId), getPage(db, viewer, toId)]);
  if (!a || a.trashedAt || !b || b.trashedAt) return null;
  const max = Math.min(Math.max(opts.maxSteps ?? PATH_MAX_STEPS, 1), PATH_MAX_STEPS);
  if (a.id === b.id) return { found: true, pages: [endOf(a)], hops: [] };

  // Two searches meeting in the middle; each page remembers the link that reached it.
  const seen = [new Map<string, LinkRow | null>([[a.id, null]]), new Map<string, LinkRow | null>([[b.id, null]])] as const;
  const depth = [new Map([[a.id, 0]]), new Map([[b.id, 0]])] as const;
  const frontier: [string[], string[]] = [[a.id], [b.id]];
  let meet: string | null = null;
  let steps = 0;
  while (steps < max && frontier[0].length && frontier[1].length) {
    const side = frontier[0].length <= frontier[1].length ? 0 : 1;
    const other = (1 - side) as 0 | 1;
    const rows = await linksAround(db, viewer, frontier[side]);
    const here = new Set(frontier[side]);
    const next: string[] = [];
    let best = Infinity;
    for (const r of rows) {
      const page = here.has(r.from_page_id) ? r.to_page_id : r.from_page_id;
      if (seen[side].has(page)) continue;
      const d = depth[side].get(here.has(r.from_page_id) ? r.from_page_id : r.to_page_id)! + 1;
      seen[side].set(page, r);
      depth[side].set(page, d);
      next.push(page);
      // The whole layer is looked at, so the meeting kept is the one with the shortest chain.
      const theirs = depth[other].get(page);
      if (theirs !== undefined && d + theirs < best) {
        best = d + theirs;
        meet = page;
      }
    }
    steps++;
    frontier[side] = next;
    if (meet) break;
    if (seen[0].size + seen[1].size > PATH_MAX_REACHED) return { found: false, reason: "too-far", steps };
  }
  if (!meet) return { found: false, reason: frontier[0].length && frontier[1].length ? "too-far" : "not-connected", steps };

  // Walk back to each end from where they met.
  const chain: string[] = [meet];
  const hops: PathHop[] = [];
  const walk = (side: 0 | 1, start: string, onto: (id: string, link: LinkRow) => void) => {
    let at = start;
    for (let link = seen[side].get(at); link; link = seen[side].get(at)) {
      const prev = link.from_page_id === at ? link.to_page_id : link.from_page_id;
      onto(prev, link);
      at = prev;
    }
  };
  walk(0, meet, (prev, link) => {
    chain.unshift(prev);
    hops.unshift(hopOf(link));
  });
  walk(1, meet, (next, link) => {
    chain.push(next);
    hops.push(hopOf(link));
  });
  const ends = await pageEnds(db, viewer, chain);
  return { found: true, pages: chain.map((id) => ends.get(id)!), hops };
}

const hopOf = (r: LinkRow): PathHop => ({ from: r.from_page_id, to: r.to_page_id, type: r.link_type, context: r.context, heading: r.heading, anchor: r.target_anchor });

async function pageEnds(db: DbOrTx, viewer: Viewer, ids: string[]): Promise<Map<string, LinkEnd>> {
  const rows = (await db.execute(sql`
    SELECT p.id, p.title, p.kind, s.id AS space_id, s.slug, s.name AS space_name
      FROM pages p JOIN spaces s ON s.id = p.space_id
     WHERE p.organisation_id = ${viewer.organisationId} AND p.id = ANY(${sql.param(ids)}::text[]) AND p.space_id IN ${readableSpaceIds(viewer)}`)) as unknown as Array<{
    id: string;
    title: string;
    kind: PageKind;
    space_id: string;
    slug: string;
    space_name: string;
  }>;
  return new Map(rows.map((r) => [r.id, { id: r.id, title: r.title, kind: r.kind, space: { id: r.space_id, slug: r.slug, name: r.space_name } }]));
}

export interface MappedPage extends LinkEnd {
  /** Readable pages it links to, and that link to it. */
  linksOut: number;
  linksIn: number;
}

export interface GraphMap {
  /** What was mapped: a space, a branch of one (its top page), or everything the viewer can read. */
  scope: { space: { id: string; slug: string; name: string } | null; under: LinkEnd | null };
  pages: number;
  /** Links between two pages in the scope, and links from the scope to readable pages outside it. */
  links: { inside: number; outward: number; inward: number };
  hubs: MappedPage[];
  /** Pages nothing links to, those that link to nothing first; `total` counts them all. */
  unlinked: { total: number; pages: MappedPage[] };
  /** The scope's top-level parts (spaces, or the branches under the scope's top) and the links between them. */
  parts: Array<{ id: string; title: string; pages: number; linksInside: number }>;
  between: Array<{ from: string; to: string; links: number }>;
  types: Array<{ type: string; links: number }>;
}

/**
 * The shape of a space (or a branch of it, or everything the viewer can read): its hubs, the pages
 * nothing links to, its parts and how they link, and its typed links. Null when the space or the
 * branch is missing or unreadable.
 */
export async function graphMap(db: DbOrTx, viewer: Viewer, opts: { spaceId?: string; underId?: string; limit?: number } = {}): Promise<GraphMap | null> {
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const space = opts.spaceId ? await getSpace(db, viewer, { id: opts.spaceId }) : null;
  if (opts.spaceId && !space) return null;
  const under = opts.underId ? await getPage(db, viewer, opts.underId) : null;
  if (opts.underId && (!under || under.trashedAt || (space && under.spaceId !== space.id))) return null;
  const spaces = await listSpaces(db, viewer);

  const pages = (await db.execute(sql`
    WITH RECURSIVE sub AS (
      SELECT id FROM pages WHERE id = ${under?.id ?? null}
      UNION ALL SELECT c.id FROM pages c JOIN sub ON c.parent_id = sub.id WHERE c.trashed_at IS NULL)
    SELECT p.id, p.title, p.kind, p.space_id, p.parent_id, p.rendition_of
      FROM pages p
     WHERE p.organisation_id = ${viewer.organisationId} AND p.trashed_at IS NULL AND p.space_id IN ${readableSpaceIds(viewer)}
       AND (${space?.id ?? null}::text IS NULL OR p.space_id = ${space?.id ?? null})
       AND (${under?.id ?? null}::text IS NULL OR p.id IN (SELECT id FROM sub))`)) as unknown as Array<{
    id: string;
    title: string;
    kind: PageKind;
    space_id: string;
    parent_id: string | null;
    rendition_of: string | null;
  }>;
  const inScope = new Map(pages.map((p) => [p.id, p]));
  const links = (await db.execute(sql`
    SELECT l.from_page_id, l.to_page_id, l.link_type
      FROM links l
      JOIN pages a ON a.id = l.from_page_id
      JOIN pages b ON b.id = l.to_page_id
     WHERE l.organisation_id = ${viewer.organisationId} AND l.to_page_id IS NOT NULL AND l.from_page_id <> l.to_page_id
       AND a.trashed_at IS NULL AND b.trashed_at IS NULL
       AND a.space_id IN ${readableSpaceIds(viewer)} AND b.space_id IN ${readableSpaceIds(viewer)}
       AND (a.space_id = ANY(${sql.param([...new Set(pages.map((p) => p.space_id))])}::text[]) OR b.space_id = ANY(${sql.param([...new Set(pages.map((p) => p.space_id))])}::text[]))`)) as unknown as Array<{
    from_page_id: string;
    to_page_id: string;
    link_type: string | null;
  }>;

  const out = new Map<string, Set<string>>();
  const into = new Map<string, Set<string>>();
  const add = (m: Map<string, Set<string>>, k: string, v: string) => m.set(k, (m.get(k) ?? new Set()).add(v));
  const counts = { inside: 0, outward: 0, inward: 0 };
  const types = new Map<string, number>();
  // The part each page belongs to: its space (mapping everything), or its top page under the scope.
  const spaceName = new Map(spaces.map((s) => [s.id, s]));
  const partOf = (id: string): string | null => {
    const p = inScope.get(id);
    if (!p) return null;
    if (!space && !under) return p.space_id;
    let at = p;
    for (;;) {
      const parent = at.parent_id ? inScope.get(at.parent_id) : undefined;
      if (!parent || parent.id === under?.id) return at.id === under?.id ? null : at.id;
      at = parent;
    }
  };
  const between = new Map<string, number>();
  const partLinks = new Map<string, number>();
  for (const l of links) {
    const fin = inScope.has(l.from_page_id);
    const tin = inScope.has(l.to_page_id);
    if (!fin && !tin) continue;
    if (fin) add(out, l.from_page_id, l.to_page_id);
    if (tin) add(into, l.to_page_id, l.from_page_id);
    if (fin && tin) {
      counts.inside++;
      if (l.link_type) types.set(l.link_type, (types.get(l.link_type) ?? 0) + 1);
      const pa = partOf(l.from_page_id);
      const pb = partOf(l.to_page_id);
      if (pa && pb && pa !== pb) between.set(`${pa}\n${pb}`, (between.get(`${pa}\n${pb}`) ?? 0) + 1);
      else if (pa && pa === pb) partLinks.set(pa, (partLinks.get(pa) ?? 0) + 1);
    } else if (fin) counts.outward++;
    else counts.inward++;
  }

  const spaceOf = (id: string) => {
    const s = spaceName.get(id)!;
    return { id: s.id, slug: s.slug, name: s.name };
  };
  const mapped = (p: (typeof pages)[number]): MappedPage => ({
    id: p.id,
    title: p.title,
    kind: p.kind,
    space: spaceOf(p.space_id),
    linksOut: out.get(p.id)?.size ?? 0,
    linksIn: into.get(p.id)?.size ?? 0,
  });
  const all = pages.map(mapped);
  const hubs = all
    .filter((p) => p.linksIn + p.linksOut > 0)
    .sort((x, y) => y.linksIn + y.linksOut - (x.linksIn + x.linksOut) || y.linksIn - x.linksIn || x.title.localeCompare(y.title))
    .slice(0, limit);
  const holders = new Set(pages.flatMap((p) => (p.parent_id ? [p.parent_id] : [])));
  // A folder holding pages is a place, not a page waiting for a link: it is left out of "nothing links here", as is a
  // rendition of a doc in scope (H8), which its doc carries.
  const carried = new Set(pages.filter((p) => p.rendition_of && inScope.get(p.rendition_of)?.kind === "doc").map((p) => p.id));
  const lonely = all.filter((p) => p.linksIn === 0 && !(holders.has(p.id) && p.linksOut === 0) && !carried.has(p.id)).sort((x, y) => x.linksOut - y.linksOut || x.title.localeCompare(y.title));

  const partPages = new Map<string, number>();
  for (const p of pages) {
    const k = partOf(p.id);
    if (k) partPages.set(k, (partPages.get(k) ?? 0) + 1);
  }
  const partTitle = (k: string) => (!space && !under ? (spaceName.get(k)?.name ?? "") : (inScope.get(k)?.title ?? ""));
  const parts = [...partPages.entries()]
    .map(([id, n]) => ({ id, title: partTitle(id), pages: n, linksInside: partLinks.get(id) ?? 0 }))
    .sort((x, y) => y.pages - x.pages || x.title.localeCompare(y.title))
    .slice(0, limit);

  return {
    scope: { space: space ? { id: space.id, slug: space.slug, name: space.name } : null, under: under ? endOf(under) : null },
    pages: pages.length,
    links: counts,
    hubs,
    unlinked: { total: lonely.length, pages: lonely.slice(0, limit) },
    parts,
    between: [...between.entries()]
      .map(([k, n]) => {
        const [from, to] = k.split("\n");
        return { from: from!, to: to!, links: n };
      })
      .sort((x, y) => y.links - x.links)
      .slice(0, limit),
    types: [...types.entries()].map(([type, n]) => ({ type, links: n })).sort((x, y) => y.links - x.links),
  };
}
