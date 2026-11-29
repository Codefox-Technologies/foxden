import { getDb } from "@/lib/db/client";
import { spaceIdsBySlug } from "@/lib/spaces/slug";
import { wholeGraph } from "@/lib/graph/query";
import { neighbours, orphans, overview, timeline, TIMELINE_BUCKETS, type GraphPage, type TimelineBucket } from "@/lib/graph/stats";
import { addLink, linkable, linkTypeName, parseDoc, removeLinks } from "@/lib/links/parse";
import { key as titleKey, resolveTitles } from "@/lib/links/write";
import { getPage } from "@/lib/pages/queries";
import { search, SEARCH_LIMIT } from "@/lib/search/query";
import { writeOrPropose } from "@/lib/write/write";
import { latestVersion, versionText } from "@/lib/write/versions";
import type { McpCtx } from "./auth";
import {
  actorOf,
  findSpace,
  FLAGGED_FOR_AGENT,
  flaggedPages,
  int,
  json,
  KEY_REFUSED,
  keyDescription,
  keyOf,
  NOT_FOUND_PAGE,
  NOT_FOUND_SPACE,
  pageUrl,
  refuse,
  retried,
  str,
  viewerOf,
  WRITE,
  writeRefusal,
  type Tool,
} from "./answer";
import { proposedAnswer } from "./propose";

/**
 * The graph screen over MCP (design §7.4): its numbers (`graph`'s overview, orphans and timeline
 * actions), search seen as a graph (its search action), and making or removing one link (`link_pages`,
 * `unlink_pages`). Every read is the screen's own payload (`wholeGraph`) under the caller's access, so a
 * page they cannot open is in no list and no count (§7.5). The reads are served only as `graph`'s actions
 * (lib/mcp/graph-tool.ts); their own names are no longer tools.
 *
 * A link is words in a page, so the two writes are saves of the page it is written in: through the
 * write path (`writeOrPropose`) on the version the caller names, with an idempotency key, landing as a
 * version or a proposal exactly where `save_page` would.
 */

const READ = { readOnlyHint: true, openWorldHint: false } as const;

const out = (p: GraphPage) => ({ page_id: p.id, title: p.title, kind: p.kind, space: p.space, url: pageUrl(p.id) });

/** The payload for the caller: every space they read, or (`scoped`) only the one named by id or slug; null for a space they cannot read. */
async function graphFor(ctx: McpCtx, space: unknown, opts: { scoped: boolean }) {
  let spaceId: string | undefined;
  if (space !== undefined) {
    const found = await findSpace(ctx, str(space));
    if (!found) return null;
    spaceId = found.id;
  }
  return { payload: await wholeGraph(getDb(), viewerOf(ctx), opts.scoped && spaceId ? { spaceId } : {}), spaceId };
}

const SPACE_PARAM = { type: "string", description: "A space's id or slug; omit it for every space you can read." } as const;

const overviewTool: Tool = {
  def: {
    name: "graph_overview",
    title: "The graph in numbers",
    description:
      "The knowledge graph as the graph screen counts it, over every page you can read (or one space, counting only the links inside it): " +
      "pages and links (each linked pair once), pages per space, kind (doc, file, artifact) and author of the newest version, " +
      "agent_written (pages an AI wrote a version of, versions written over MCP, pages whose newest version an agent wrote), " +
      "unlinked (pages with no link either way, folders left out: graph_orphans lists them), typed links per type, " +
      "and hubs, the most linked pages (read them first). Start here, then walk from a hub with related.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_PARAM,
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many hubs and authors to list (default 20)." },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const limit = int(args.limit, "limit", { min: 1, max: 100, fallback: 20 });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const graph = await graphFor(ctx, args.space, { scoped: true });
    if (!graph) return NOT_FOUND_SPACE();
    const o = overview(graph.payload, { limit: limit as number });
    return json({ ...o, hubs: o.hubs.map((h) => ({ ...out(h), links: h.links })) });
  },
};

const orphansTool: Tool = {
  def: {
    name: "graph_orphans",
    title: "Pages nothing connects",
    description:
      "The pages you can read that link to nothing and that nothing links to (the graph screen's tray; folders left out), least recently changed first: " +
      "often out of date, or missing a link from where they belong. With space, those in that space, still judged by every link you can see. " +
      "Link one from its space's index page with link_pages, or to the page it belongs beside.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_PARAM,
        offset: { type: "integer", minimum: 0, description: "How many to skip (default 0)." },
        limit: { type: "integer", minimum: 1, maximum: 100, description: "How many (default 50)." },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const offset = int(args.offset, "offset", { min: 0, fallback: 0 });
    const limit = int(args.limit, "limit", { min: 1, max: 100, fallback: 50 });
    for (const bad of [offset, limit]) if (typeof bad === "string") return refuse("invalid-argument", bad);
    const graph = await graphFor(ctx, args.space, { scoped: false });
    if (!graph) return NOT_FOUND_SPACE();
    const found = orphans(graph.payload, { offset: offset as number, limit: limit as number, spaceId: graph.spaceId });
    const end = (offset as number) + found.pages.length;
    return json({
      total: found.total,
      pages: found.pages.map((p) => ({ ...out(p), changed: p.changed, agent_written: p.agent_written })),
      next_offset: end < found.total ? end : null,
    });
  },
};

const NEIGHBOURS_MAX = 25;

const searchTool: Tool = {
  def: {
    name: "graph_search",
    title: "Search, with each hit's links",
    description:
      "search, answered as a graph: the pages whose words match (best first), each with its neighbours one step out: the pages it links to (direction out), " +
      "that link to it (in) or both, the typed links between them (their frontmatter properties), and how many it has in all (links). " +
      "Only pages you can read, at either end. Read the hit, or walk further with related.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Words to find; every one must match." },
        space: { type: "string", description: "Search one space (id or slug); neighbours may be in any space you can read." },
        limit: { type: "integer", minimum: 1, maximum: 20, description: "How many hits (default 10)." },
        neighbours: { type: "integer", minimum: 0, maximum: NEIGHBOURS_MAX, description: "Neighbours per hit, best connected first (default 10)." },
      },
      required: ["query"],
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const query = str(args.query);
    if (!query) return refuse("invalid-argument", "Send the words to find as query.");
    const limit = int(args.limit, "limit", { min: 1, max: 20, fallback: 10 });
    const per = int(args.neighbours, "neighbours", { min: 0, max: NEIGHBOURS_MAX, fallback: 10 });
    for (const bad of [limit, per]) if (typeof bad === "string") return refuse("invalid-argument", bad);
    let spaceId: string | undefined;
    if (args.space !== undefined) {
      const space = await findSpace(ctx, str(args.space));
      if (!space) return NOT_FOUND_SPACE();
      spaceId = space.id;
    }
    // §16.4: an agent's search leaves out flagged versions altogether, as `search` does.
    const found = await search(getDb(), viewerOf(ctx), query, spaceId ? { spaceId } : {}, { limit: Math.min(limit as number, SEARCH_LIMIT), withoutFlagged: ctx.user.kind === "agent" });
    const around = found.hits.length ? neighbours(await wholeGraph(getDb(), viewerOf(ctx)), found.hits.map((h) => h.id), { limit: per as number }) : new Map();
    return json({
      total: found.total,
      hits: found.hits.map((h) => {
        const n = around.get(h.id) ?? { links: 0, neighbours: [] };
        return {
          page_id: h.id,
          title: h.title,
          kind: h.kind,
          space: h.space,
          url: pageUrl(h.id),
          snippet: h.snippet.map((p) => (p.hit ? `**${p.text}**` : p.text)).join(""),
          links: n.links,
          neighbours: n.neighbours.map((x: (typeof n.neighbours)[number]) => ({ ...out(x), direction: x.direction, types: x.types })),
        };
      }),
    });
  },
};

const timelineTool: Tool = {
  def: {
    name: "graph_timeline",
    title: "How the graph grew",
    description:
      "The graph screen's time control as numbers: per day, week (from Monday) or month in UTC, the pages made (an import's at its commit's time), " +
      "those an AI made (created_by_ai), the links first written (links_added) and how many pages there were at the period's end (total_pages). " +
      "Only periods with something in them, oldest first, the newest limit of them; since starts later. With space, that space and the links inside it.",
    inputSchema: {
      type: "object",
      properties: {
        space: SPACE_PARAM,
        bucket: { type: "string", enum: [...TIMELINE_BUCKETS], description: "The period (default week)." },
        since: { type: "string", description: "An ISO date or time: count from then on (earlier pages still count in total_pages)." },
        limit: { type: "integer", minimum: 1, maximum: 366, description: "How many periods, newest kept (default 52)." },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx, args) => {
    const limit = int(args.limit, "limit", { min: 1, max: 366, fallback: 52 });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const bucket = (str(args.bucket) || "week") as TimelineBucket;
    if (!TIMELINE_BUCKETS.includes(bucket)) return refuse("invalid-argument", 'bucket is "day", "week" or "month".');
    let since: number | undefined;
    if (args.since !== undefined) {
      const at = Date.parse(str(args.since));
      if (Number.isNaN(at)) return refuse("invalid-argument", "since is an ISO date or time, such as 2026-09-01.");
      since = Math.floor(at / 1000);
    }
    const graph = await graphFor(ctx, args.space, { scoped: true });
    if (!graph) return NOT_FOUND_SPACE();
    return json({ ...timeline(graph.payload, { bucket, since, limit: limit as number }) });
  },
};

interface LinkTarget {
  from: NonNullable<Awaited<ReturnType<typeof getPage>>>;
  to: NonNullable<Awaited<ReturnType<typeof getPage>>>;
  base: number;
  markdown: string;
}

/**
 * The two pages a link write names, both live and readable, and the text of the version it is based
 * on: refused as `save_page` would be when the base is not the newest, the page is not a doc, or an
 * agent would be rewriting a credential-flagged version it may not read. A retry (a key already
 * answered) is not held to the newest version: the write path answers it from its receipt.
 */
async function linkTarget(ctx: McpCtx, args: Record<string, unknown>, key: string): Promise<LinkTarget | { refused: ReturnType<typeof refuse> }> {
  const base = args.base_version;
  if (typeof base !== "number" || !Number.isInteger(base) || base < 1) return { refused: refuse("invalid-argument", "base_version is the version of page_id you read (read_page's latest_version).") };
  const viewer = viewerOf(ctx);
  const [from, to] = await Promise.all([getPage(getDb(), viewer, str(args.page_id)), getPage(getDb(), viewer, str(args.to_page_id))]);
  if (!from || from.trashedAt || !to || to.trashedAt) return { refused: NOT_FOUND_PAGE() };
  if (from.id === to.id) return { refused: refuse("invalid-argument", "A page links to another page: page_id and to_page_id are the same.") };
  if (from.kind !== "doc") return { refused: refuse("not-a-doc", "Links are written in a doc's text; this page is a file or an artifact. Link it from a doc instead.") };
  const latest = await latestVersion(getDb(), from.id);
  if (latest && latest.number !== base && !(await retried(ctx, key))) return { refused: refuse("stale-base", "The page has a newer version than base_version. Read it and try again.", { current_version: latest.number }) };
  if (ctx.user.kind === "agent" && (await flaggedPages([from.id])).has(from.id)) return { refused: FLAGGED_FOR_AGENT() };
  return { from, to, base, markdown: (await versionText(getDb(), from.id, base)) ?? "" };
}

/**
 * The links the base version's text makes to `to`, by ordinal, of one type when given (null: plain ones):
 * each resolved as the links index resolves it (`writeLinks`), by its page's id, or by its title in its
 * space (the linking page's own when it names none). Read from the text, not the index, so a retry on
 * an older version sees what that version said.
 */
async function linksTo(t: LinkTarget, organisationId: string, type: string | null | undefined): Promise<Set<number>> {
  const links = parseDoc(t.markdown).links.filter((l) => !l.record && (type === undefined || l.type === type));
  const slugs = [...new Set(links.flatMap((l) => (l.title !== null && l.space ? [l.space] : [])))];
  const slugIds = await spaceIdsBySlug(getDb(), organisationId, slugs);
  const titled = links.flatMap((l) => {
    const spaceId = l.title === null ? undefined : l.space ? slugIds.get(l.space) : t.from.space.id;
    return spaceId ? [{ link: l, spaceId }] : [];
  });
  const resolved = await resolveTitles(getDb(), organisationId, titled.map((n) => ({ spaceId: n.spaceId, title: n.link.title! })));
  return new Set([
    ...links.filter((l) => l.pageId === t.to.id).map((l) => l.ordinal),
    ...titled.filter((n) => resolved.get(titleKey(n.spaceId, n.link.title!)) === t.to.id).map((n) => n.link.ordinal),
  ]);
}

/** A write's answer, as `save_page` gives it. */
function saved(ctx: McpCtx, result: Awaited<ReturnType<typeof writeOrPropose>>, extra: Record<string, unknown>) {
  if (!result.ok) return writeRefusal(result);
  if (result.outcome === "proposed") return json({ ...proposedAnswer(result, ctx), ...extra });
  return json({
    page_id: result.pageId,
    version: result.version,
    outcome: result.outcome,
    credential_flagged: result.credentialFlagged,
    replayed: result.replayed,
    url: pageUrl(result.pageId),
    session_id: ctx.sessionId,
    ...extra,
  });
}

const WRITE_PARAMS = {
  page_id: { type: "string", description: "The page the link is written in (a doc)." },
  to_page_id: { type: "string", description: "The page it links to." },
  base_version: { type: "integer", minimum: 1, description: "The version of page_id you read: read_page's latest_version." },
  idempotency_key: { type: "string", description: keyDescription },
} as const;

const linkPagesTool: Tool = {
  def: {
    name: "link_pages",
    title: "Link one page to another",
    description:
      "Write a link from one page (a doc) to another, saved as a new version of the linking page on the version you read (base_version), exactly as save_page would save it: " +
      "a version in your own space, a space you made, or one where AI writes directly; elsewhere a proposal for a person to review (outcome \"proposed\"). " +
      "With type, a typed link: a frontmatter property of that name (supersedes, decided-in, owner), added beside any values it already holds. " +
      "Without, a plain link in a new last paragraph: sentence is that line, with {link} where the link goes (default \"See also {link}.\"); say why the pages relate, " +
      "since the sentence is what related and backlinks show. The link is [[Title]] ([[space-slug:Title]] from another space), or the page's address when its title is ambiguous. " +
      "A link of that type that is already there is answered already_linked, with nothing saved. To link inside the body's own sentences, rewrite the page with save_page.",
    inputSchema: {
      type: "object",
      properties: {
        ...WRITE_PARAMS,
        type: { type: "string", description: "A typed link's name: a frontmatter property, letters, digits, _ . and - (not tags)." },
        sentence: { type: "string", description: "A plain link's line, one sentence with {link} where the link goes." },
        note: { type: "string", description: "A short note on the version." },
      },
      required: ["page_id", "to_page_id", "base_version", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    const type = args.type === undefined ? null : str(args.type);
    if (type !== null && !linkTypeName(type)) return refuse("invalid-argument", "type is a frontmatter property name: up to 63 letters, digits, _ . or -, and not tags.");
    const sentence = args.sentence === undefined ? null : str(args.sentence);
    if (sentence !== null && (type !== null || !sentence || /\n/.test(sentence) || sentence.length > 500)) {
      return refuse("invalid-argument", "sentence is a plain link's line: one sentence of at most 500 characters, and not sent with type.");
    }
    const target = await linkTarget(ctx, args, key);
    if ("refused" in target) return target.refused;
    const { from, to } = target;
    if ((await linksTo(target, ctx.user.organisationId, type)).size) {
      return json({ page_id: from.id, to_page_id: to.id, type, already_linked: true, version: target.base, url: pageUrl(from.id), message: "That link is already there: nothing was saved." });
    }
    const resolved = await resolveTitles(getDb(), ctx.user.organisationId, [{ spaceId: to.space.id, title: to.title }]);
    const written =
      linkable(to.title) && resolved.get(titleKey(to.space.id, to.title)) === to.id
        ? `[[${to.space.id === from.space.id ? "" : `${to.space.slug}:`}${to.title}]]`
        : `[${to.title.replace(/[[\]]/g, "")}](/p/${to.id})`;
    const markdown = addLink(target.markdown, written, { type, sentence });
    const result = await writeOrPropose({
      actor: actorOf(ctx),
      organisationId: ctx.user.organisationId,
      pageId: from.id,
      baseVersion: target.base,
      markdown,
      channel: "mcp",
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
      note: str(args.note) || `Linked to ${to.title}${type ? ` (${type})` : ""}.`,
    });
    return saved(ctx, result, { to_page_id: to.id, type, written });
  },
};

const unlinkPagesTool: Tool = {
  def: {
    name: "unlink_pages",
    title: "Remove a page's links to another",
    description:
      "Remove every link one page (a doc) makes to another, or only those of one type, saved as a new version of the linking page on the version you read, exactly as save_page would " +
      "(a version where your saves land, a proposal for a person to review elsewhere). A link in the text becomes the words it showed, so its sentence still reads; " +
      "a typed link leaves its frontmatter property, and the property goes when nothing is left in it. Links to it from other pages are theirs: backlinks lists them. " +
      "Refused not-linked when the version makes no such link.",
    inputSchema: {
      type: "object",
      properties: {
        ...WRITE_PARAMS,
        type: { type: ["string", "null"], description: "Only links of this type; null for only plain links. Omit it for every link to the page." },
        note: { type: "string", description: "A short note on the version." },
      },
      required: ["page_id", "to_page_id", "base_version", "idempotency_key"],
      additionalProperties: false,
    },
    annotations: WRITE,
  },
  handler: async (ctx, args) => {
    const key = keyOf(args);
    if (!key) return KEY_REFUSED();
    if (args.type !== undefined && args.type !== null && typeof args.type !== "string") return refuse("invalid-argument", "type is a link type, or null for plain links.");
    const type = args.type === undefined ? undefined : args.type === null ? null : str(args.type);
    const target = await linkTarget(ctx, args, key);
    if ("refused" in target) return target.refused;
    const { from, to } = target;
    const ordinals = await linksTo(target, ctx.user.organisationId, type);
    const removed = ordinals.size ? removeLinks(target.markdown, (l) => ordinals.has(l.ordinal)) : null;
    if (!removed) return refuse("not-linked", `Version ${target.base} of this page makes no ${type ? `${type} ` : type === null ? "plain " : ""}link to that page.`);
    const result = await writeOrPropose({
      actor: actorOf(ctx),
      organisationId: ctx.user.organisationId,
      pageId: from.id,
      baseVersion: target.base,
      markdown: removed.markdown,
      channel: "mcp",
      idempotencyKey: key,
      mcpSessionId: ctx.sessionId,
      note: str(args.note) || `Unlinked ${to.title}.`,
    });
    return saved(ctx, result, { to_page_id: to.id, removed: removed.removed });
  },
};

/** The two link writes, each a tool of its own. */
export const graphTools: Tool[] = [linkPagesTool, unlinkPagesTool];

/** The graph screen's four reads, served only as `graph`'s actions (lib/mcp/graph-tool.ts). */
export const graphReadTools: Tool[] = [overviewTool, orphansTool, searchTool, timelineTool];
