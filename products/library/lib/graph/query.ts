/**
 * The graph (design §7.4), read from the links table backlinks already need: there is no graph
 * database. Every read takes the viewer and joins through `readableSpace` (§7.5): a node is a live
 * page in a space they can open, an edge joins two such pages, and nothing about any other page (its
 * title, its existence, a link to or from it) reaches a payload, a count or a cluster.
 *
 * - `wholeGraph`: every page the viewer can open and every link between them, as columns
 *   (`lib/graph/payload.ts`), for the graph screen, home and a space's constellation. Clustering and
 *   layout are the screen's: they are computed from what this sends, so they cannot know more.
 * - `localGraph`: one page's neighbourhood with each link's sentence, for the page's local graph and
 *   a node's hover card (`related`, one or two steps).
 */
import { sql, type SQL } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { users, type PageKind } from "@/lib/db/schema";
import { readableSpaceIds, related, RELATED_MAX_PAGES } from "@/lib/links/queries";
import { isFolder } from "@/lib/pages/folder";
import { listSpaces, type SpaceView, type Viewer } from "@/lib/spaces/access";
import { legacyKindOf } from "@/lib/spaces/types";
import { KIND_CODES, type GraphAuthor, type GraphPayload, type GraphSpace, type LocalGraphPayload } from "./payload";

const seconds = (d: Date | string | null): number => (d ? Math.floor(new Date(d).getTime() / 1000) : 0);

/** A space as the graph draws it: its manager's colour (0018), and its type's slot (0043) for a shared space. */
const spaceOf = (s: SpaceView, colours: Map<string, number | null>): GraphSpace => ({
  id: s.id,
  slug: s.slug,
  name: s.name,
  kind: legacyKindOf(s),
  colour: colours.get(s.id) ?? null,
  slot: s.kind === "shared" ? (s.type?.graphSlot ?? null) : null,
  type: s.type?.plural ?? null,
});

/** Each readable space's graph colour (0018), a manager's choice; absent is by its kind. */
async function spaceColours(db: DbOrTx, spaceIds: string[]): Promise<Map<string, number | null>> {
  if (!spaceIds.length) return new Map();
  const rows = (await db.execute(sql`
    SELECT id, graph_colour FROM spaces WHERE id = ANY(${sql.param(spaceIds)}::text[])`)) as unknown as Array<{ id: string; graph_colour: number | null }>;
  return new Map(rows.map((r) => [r.id, r.graph_colour]));
}

interface NodeRow {
  id: string;
  title: string;
  space_id: string;
  parent_id: string | null;
  kind: PageKind;
  made_as_folder: boolean;
  empty: boolean | null;
  live: boolean;
  born: Date | string | null;
  changed: Date | string | null;
  ai: number;
  ai_at: Date | string | null;
  last_user: string | null;
  last_imported: string | null;
  user_ids: string[] | null;
  imported: string[] | null;
  tags: string[] | null;
  rendition_of: string | null;
}

interface EdgeRow {
  from_page_id: string;
  to_page_id: string;
  link_type: string | null;
  since: Date | string;
  weight: number;
}

/**
 * Every page the viewer can open, and every link between two of them, in one payload; `spaceId`
 * narrows it to one readable space (its constellation), counting only the links inside it. Nodes come
 * in tree order (space, then sibling order), so a page's parent is always before it.
 */
export async function wholeGraph(db: DbOrTx, viewer: Viewer, opts: { spaceId?: string } = {}): Promise<GraphPayload> {
  const readable = await listSpaces(db, viewer);
  const spaces = opts.spaceId ? readable.filter((s) => s.id === opts.spaceId) : readable;
  const at = Math.floor(Date.now() / 1000);
  const empty: GraphPayload = {
    at,
    spaces: [],
    authors: [],
    types: [],
    tags: [],
    nodes: { id: [], title: [], space: [], parent: [], kind: [], folder: [], born: [], changed: [], ai: [], aiAt: [], author: [], authors: [], tags: [], rendition: [] },
    edges: { from: [], to: [], type: [], since: [], weight: [] },
  };
  if (!spaces.length) return empty;
  const spaceIds = spaces.map((s) => s.id);
  const inSpaces: SQL = sql`p.organisation_id = ${viewer.organisationId} AND p.space_id = ANY(${sql.param(spaceIds)}::text[]) AND p.trashed_at IS NULL`;

  const [nodeRows, edgeRows, colours] = await Promise.all([
    db.execute(sql`
      WITH n AS (SELECT p.id, p.title, p.space_id, p.parent_id, p.kind, p.sort_key, p.made_as_folder, p.rendition_of FROM pages p WHERE ${inSpaces}),
      agg AS (
        SELECT v.page_id, min(v.created_at) AS born, max(v.created_at) AS changed,
               count(*) FILTER (WHERE v.channel = 'mcp')::int AS ai, min(v.created_at) FILTER (WHERE v.channel = 'mcp') AS ai_at,
               array_agg(DISTINCT v.imported_author) FILTER (WHERE v.imported_author IS NOT NULL) AS imported
          FROM versions v JOIN n ON n.id = v.page_id GROUP BY v.page_id),
      who AS (SELECT v.page_id, array_agg(DISTINCT a) AS user_ids FROM versions v JOIN n ON n.id = v.page_id CROSS JOIN LATERAL unnest(v.author_ids) AS a GROUP BY v.page_id),
      latest AS (
        SELECT DISTINCT ON (v.page_id) v.page_id, v.author_ids[1] AS last_user, v.imported_author AS last_imported,
               v.blob_hash IS NULL AND coalesce(octet_length(v.markdown), 0) = 0 AS empty
          FROM versions v JOIN n ON n.id = v.page_id ORDER BY v.page_id, v.number DESC)
      SELECT n.id, n.title, n.space_id, n.parent_id, n.kind, n.made_as_folder, l.empty,
             EXISTS (SELECT 1 FROM doc_state d WHERE d.page_id = n.id AND d.state <> 'idle') AS live,
             a.born, a.changed, coalesce(a.ai, 0) AS ai, a.ai_at, l.last_user, l.last_imported, w.user_ids, a.imported, ps.tags, n.rendition_of
        FROM n
        LEFT JOIN agg a ON a.page_id = n.id
        LEFT JOIN who w ON w.page_id = n.id
        LEFT JOIN latest l ON l.page_id = n.id
        LEFT JOIN page_search ps ON ps.page_id = n.id
       ORDER BY n.space_id, n.sort_key COLLATE "C", n.id`) as unknown as Promise<NodeRow[]>,
    db.execute(sql`
      SELECT l.from_page_id, l.to_page_id, l.link_type, min(l.since) AS since, count(*)::int AS weight
        FROM links l
        JOIN pages p ON p.id = l.from_page_id
        JOIN pages t ON t.id = l.to_page_id
       WHERE l.organisation_id = ${viewer.organisationId} AND l.to_page_id IS NOT NULL AND l.from_page_id <> l.to_page_id
         AND ${inSpaces} AND t.trashed_at IS NULL AND t.space_id = ANY(${sql.param(spaceIds)}::text[])
       GROUP BY l.from_page_id, l.to_page_id, l.link_type`) as unknown as Promise<EdgeRow[]>,
    spaceColours(db, spaceIds),
  ]);

  // Tree order with each parent first: order by depth within the space's sibling order.
  const rows = treeOrder(nodeRows);
  const index = new Map(rows.map((r, i) => [r.id, i]));
  const spaceIndex = new Map(spaces.map((s, i) => [s.id, i]));
  const holds = new Set(rows.flatMap((r) => (r.parent_id && index.has(r.parent_id) ? [r.parent_id] : [])));

  const userIds = [...new Set(rows.flatMap((r) => [...(r.user_ids ?? []), ...(r.last_user ? [r.last_user] : [])]))];
  const people = userIds.length
    ? ((await db.execute(sql`
        SELECT id, name, kind FROM ${users} WHERE organisation_id = ${viewer.organisationId} AND id = ANY(${sql.param(userIds)}::text[])`)) as unknown as Array<{
        id: string;
        name: string;
        kind: string;
      }>)
    : [];
  const authors: GraphAuthor[] = [];
  const authorIndex = new Map<string, number>();
  const authorOf = (key: string, author: GraphAuthor) => {
    let i = authorIndex.get(key);
    if (i === undefined) {
      i = authors.push(author) - 1;
      authorIndex.set(key, i);
    }
    return i;
  };
  const person = new Map(people.map((p) => [p.id, p]));
  const userAuthor = (id: string) => {
    const p = person.get(id);
    return p ? authorOf(`u:${id}`, { name: p.name, agent: p.kind === "agent", imported: false }) : -1;
  };
  const importedAuthor = (name: string) => authorOf(`i:${name}`, { name, agent: false, imported: true });

  const tags: string[] = [];
  const tagIndex = new Map<string, number>();
  const tagOf = (t: string) => {
    let i = tagIndex.get(t);
    if (i === undefined) {
      i = tags.push(t) - 1;
      tagIndex.set(t, i);
    }
    return i;
  };

  const out = empty;
  out.spaces = spaces.map((s) => spaceOf(s, colours));
  for (const r of rows) {
    const n = out.nodes;
    n.id.push(r.id);
    n.title.push(r.title);
    n.space.push(spaceIndex.get(r.space_id)!);
    n.parent.push(r.parent_id ? (index.get(r.parent_id) ?? -1) : -1);
    n.kind.push(Math.max(0, KIND_CODES.indexOf(r.kind)));
    n.folder.push(isFolder({ kind: r.kind, empty: r.empty ?? true, live: r.live, holdsPages: holds.has(r.id), madeAsFolder: r.made_as_folder }) ? 1 : 0);
    n.born.push(seconds(r.born));
    n.changed.push(seconds(r.changed));
    n.ai.push(r.ai);
    n.aiAt.push(seconds(r.ai_at));
    n.author.push(r.last_user ? userAuthor(r.last_user) : r.last_imported ? importedAuthor(r.last_imported) : -1);
    n.authors.push([...(r.user_ids ?? []).map(userAuthor), ...(r.imported ?? []).map(importedAuthor)].filter((a) => a >= 0));
    n.tags.push((r.tags ?? []).map(tagOf));
    // A rendition (H8) names its doc only when the doc is a live doc in this payload, one the reader can open.
    const doc = r.rendition_of ? index.get(r.rendition_of) : undefined;
    n.rendition!.push(doc !== undefined && rows[doc]!.kind === "doc" ? doc : -1);
  }

  const types: string[] = [];
  const typeIndex = new Map<string, number>();
  for (const e of edgeRows) {
    const from = index.get(e.from_page_id);
    const to = index.get(e.to_page_id);
    if (from === undefined || to === undefined) continue;
    let type = -1;
    if (e.link_type) {
      type = typeIndex.get(e.link_type) ?? types.push(e.link_type) - 1;
      typeIndex.set(e.link_type, type);
    }
    out.edges.from.push(from);
    out.edges.to.push(to);
    out.edges.type.push(type);
    out.edges.since.push(seconds(e.since));
    out.edges.weight.push(e.weight);
  }
  out.authors = authors;
  out.types = types;
  out.tags = tags;
  return out;
}

/** Rows in tree order: each space's top level in sibling order, every page's children right after it. */
function treeOrder(rows: NodeRow[]): NodeRow[] {
  const ids = new Set(rows.map((r) => r.id));
  const children = new Map<string, NodeRow[]>();
  const roots: NodeRow[] = [];
  for (const r of rows) {
    if (r.parent_id && ids.has(r.parent_id)) {
      const list = children.get(r.parent_id) ?? [];
      list.push(r);
      children.set(r.parent_id, list);
    } else roots.push(r);
  }
  const out: NodeRow[] = [];
  const stack = [...roots].reverse();
  while (stack.length) {
    const r = stack.pop()!;
    out.push(r);
    const kids = children.get(r.id);
    if (kids) for (let i = kids.length - 1; i >= 0; i--) stack.push(kids[i]!);
  }
  return out;
}

/** How many pages a local graph shows at most: a panel beside a doc, not the whole graph. */
export const LOCAL_MAX_PAGES = 80;

/**
 * One page's neighbourhood, one or two steps out, with each link's sentence and heading: `related`
 * (§7.4) and, for every page in it, how connected it is among everything the viewer can open. Null
 * when the page is missing, trashed or unreadable, exactly as `related` answers.
 */
export async function localGraph(db: DbOrTx, viewer: Viewer, pageId: string, opts: { depth?: 1 | 2; limit?: number } = {}): Promise<LocalGraphPayload | null> {
  const limit = Math.min(opts.limit ?? LOCAL_MAX_PAGES, RELATED_MAX_PAGES);
  const found = await related(db, viewer, pageId, { depth: opts.depth ?? 1, limit });
  if (!found) return null;
  const all = [{ ...found.page, depth: 0 as const }, ...found.pages];
  const ids = all.map((p) => p.id);
  const [facts, colours, readable] = await Promise.all([
    db.execute(sql`
      SELECT p.id,
             (SELECT count(*)::int FROM links l JOIN pages o ON o.id = CASE WHEN l.from_page_id = p.id THEN l.to_page_id ELSE l.from_page_id END
               WHERE l.organisation_id = ${viewer.organisationId} AND (l.from_page_id = p.id OR l.to_page_id = p.id)
                 AND l.to_page_id IS NOT NULL AND l.from_page_id <> l.to_page_id
                 AND o.trashed_at IS NULL AND o.space_id IN ${readableSpaceIds(viewer)}) AS degree,
             (SELECT count(*)::int FROM versions v WHERE v.page_id = p.id AND v.channel = 'mcp') AS ai
        FROM pages p WHERE p.organisation_id = ${viewer.organisationId} AND p.id = ANY(${sql.param(ids)}::text[])`) as unknown as Promise<
      Array<{ id: string; degree: number; ai: number }>
    >,
    spaceColours(db, [...new Set(all.map((p) => p.space.id))]),
    listSpaces(db, viewer),
  ]);
  const viewOf = new Map(readable.map((s) => [s.id, s]));
  const fact = new Map(facts.map((f) => [f.id, f]));
  const spaces: GraphSpace[] = [];
  const spaceIndex = new Map<string, number>();
  for (const p of all) {
    if (spaceIndex.has(p.space.id)) continue;
    spaceIndex.set(p.space.id, spaces.length);
    const view = viewOf.get(p.space.id);
    spaces.push(view ? spaceOf(view, colours) : { id: p.space.id, slug: p.space.slug, name: p.space.name, kind: "team", colour: colours.get(p.space.id) ?? null, slot: null });
  }
  return {
    root: found.page.id,
    depth: opts.depth ?? 1,
    spaces,
    nodes: all.map((p) => ({
      id: p.id,
      title: p.title,
      space: spaceIndex.get(p.space.id)!,
      kind: p.kind,
      depth: p.depth,
      degree: fact.get(p.id)?.degree ?? 0,
      ai: fact.get(p.id)?.ai ?? 0,
    })),
    edges: found.edges.map((e) => ({ from: e.from, to: e.to, type: e.type, context: e.context, heading: e.heading })),
    truncated: found.truncated,
  };
}
