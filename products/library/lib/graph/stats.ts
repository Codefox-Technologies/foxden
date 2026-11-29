/**
 * The graph screen's numbers, for an agent (MCP's `graph_*` tools): computed from the payload the
 * screen draws (`wholeGraph`, `lib/graph/query.ts`) through the screen's own model
 * (`components/graph/model.ts`), so an answer can no more name a page the caller cannot open than the
 * screen can (§7.5). Pure: `stats.test.ts` holds it without a database.
 */
import { buildModel, type GraphModel } from "@/components/graph/model";
import { KIND_CODES, type GraphPayload, type NodeKind } from "./payload";

/** One page as every `graph_*` answer names it: compact, never its text. */
export interface GraphPage {
  id: string;
  title: string;
  kind: NodeKind;
  space: { id: string; slug: string; name: string };
}

export function pageAt(model: GraphModel, i: number): GraphPage {
  const { nodes, spaces } = model.payload;
  const s = spaces[nodes.space[i]!]!;
  return { id: nodes.id[i]!, title: nodes.title[i]!, kind: KIND_CODES[nodes.kind[i]!] ?? "doc", space: { id: s.id, slug: s.slug, name: s.name } };
}

/** Whether an AI identity wrote page i: a version over MCP, or an agent among its authors. */
function agentWritten(model: GraphModel, i: number): boolean {
  const { nodes, authors } = model.payload;
  return nodes.ai[i]! > 0 || nodes.authors[i]!.some((a) => authors[a]?.agent);
}

export interface GraphOverview {
  pages: number;
  links: number;
  folders: number;
  spaces: Array<{ id: string; slug: string; name: string; pages: number; links_inside: number; unlinked: number }>;
  kinds: Record<NodeKind, number>;
  /** Who wrote each page's newest version, most pages first. */
  authors: Array<{ name: string; agent: boolean; imported: boolean; pages: number }>;
  agent_written: { pages: number; ai_versions: number; newest_by_agent: number };
  unlinked: number;
  types: Array<{ type: string; links: number }>;
  hubs: Array<GraphPage & { links: number }>;
}

/** Counts by space, kind and author, the unlinked pages, what AI wrote, the typed links and the most linked pages. */
export function overview(payload: GraphPayload, opts: { limit: number }): GraphOverview {
  const model = buildModel(payload);
  const { nodes, spaces, authors, types } = payload;
  const perSpace = spaces.map((s) => ({ id: s.id, slug: s.slug, name: s.name, pages: 0, links_inside: 0, unlinked: 0 }));
  const kinds = Object.fromEntries(KIND_CODES.map((k) => [k, 0])) as Record<NodeKind, number>;
  const byAuthor = new Map<number, number>();
  const agent = { pages: 0, ai_versions: 0, newest_by_agent: 0 };
  let folders = 0;
  let unlinked = 0;
  for (let i = 0; i < model.n; i++) {
    const space = perSpace[nodes.space[i]!]!;
    space.pages++;
    kinds[KIND_CODES[nodes.kind[i]!] ?? "doc"]++;
    if (nodes.folder[i]) folders++;
    if (model.unlinked[i]) {
      unlinked++;
      space.unlinked++;
    }
    const a = nodes.author[i]!;
    if (a >= 0) byAuthor.set(a, (byAuthor.get(a) ?? 0) + 1);
    if (agentWritten(model, i)) agent.pages++;
    agent.ai_versions += nodes.ai[i]!;
    if (a >= 0 && authors[a]?.agent) agent.newest_by_agent++;
  }
  for (const p of model.pairs) if (nodes.space[p.a] === nodes.space[p.b]) perSpace[nodes.space[p.a]!]!.links_inside++;
  const typed = types.map((type) => ({ type, links: 0 }));
  for (let k = 0; k < payload.edges.type.length; k++) {
    const t = payload.edges.type[k]!;
    if (t >= 0) typed[t]!.links += payload.edges.weight[k]!;
  }
  const hubs = [...Array(model.n).keys()]
    .filter((i) => model.degree[i]! > 0)
    .sort((a, b) => model.degree[b]! - model.degree[a]! || nodes.title[a]!.localeCompare(nodes.title[b]!))
    .slice(0, opts.limit)
    .map((i) => ({ ...pageAt(model, i), links: model.degree[i]! }));
  return {
    pages: model.n,
    links: model.pairs.length,
    folders,
    spaces: perSpace,
    kinds,
    authors: [...byAuthor]
      .sort((x, y) => y[1] - x[1] || authors[x[0]]!.name.localeCompare(authors[y[0]]!.name))
      .slice(0, opts.limit)
      .map(([a, pages]) => ({ ...authors[a]!, pages })),
    agent_written: agent,
    unlinked,
    types: typed.sort((a, b) => b.links - a.links),
    hubs,
  };
}

export interface Orphans {
  total: number;
  pages: Array<GraphPage & { changed: string; agent_written: boolean }>;
}

/**
 * The pages that link to nothing and that nothing links to (the screen's tray, folders left out), least recently
 * changed first; with `spaceId`, those in that space, still judged by every link in the payload.
 */
export function orphans(payload: GraphPayload, opts: { offset: number; limit: number; spaceId?: string }): Orphans {
  const model = buildModel(payload);
  const { changed, space } = payload.nodes;
  const inSpace = (i: number) => !opts.spaceId || payload.spaces[space[i]!]!.id === opts.spaceId;
  const all = [...Array(model.n).keys()].filter((i) => model.unlinked[i] && inSpace(i)).sort((a, b) => changed[a]! - changed[b]! || a - b);
  return {
    total: all.length,
    pages: all.slice(opts.offset, opts.offset + opts.limit).map((i) => ({ ...pageAt(model, i), changed: isoOf(changed[i]!), agent_written: agentWritten(model, i) })),
  };
}

export interface Neighbour extends GraphPage {
  /** `out`: the page links to it; `in`: it links to the page; `both`. */
  direction: "out" | "in" | "both";
  /** The typed links between them (their frontmatter properties); empty for plain links only. */
  types: string[];
}

/** The pages one step from each of `ids` (those in the payload), each list at most `limit`, best connected first. */
export function neighbours(payload: GraphPayload, ids: string[], opts: { limit: number }): Map<string, { links: number; neighbours: Neighbour[] }> {
  const model = buildModel(payload);
  const index = new Map(payload.nodes.id.map((id, i) => [id, i]));
  const out = new Map<string, { links: number; neighbours: Neighbour[] }>();
  for (const id of ids) {
    const i = index.get(id);
    if (i === undefined) continue;
    const found = model.incident[i]!.map((k) => {
      const p = model.pairs[k]!;
      const other = p.a === i ? p.b : p.a;
      return { other, pair: p };
    });
    const directions = new Map<number, Set<"out" | "in">>();
    const e = payload.edges;
    for (let k = 0; k < e.from.length; k++) {
      if (e.from[k] === i) (directions.get(e.to[k]!) ?? directions.set(e.to[k]!, new Set()).get(e.to[k]!)!).add("out");
      else if (e.to[k] === i) (directions.get(e.from[k]!) ?? directions.set(e.from[k]!, new Set()).get(e.from[k]!)!).add("in");
    }
    out.set(id, {
      links: found.length,
      neighbours: found
        .sort((x, y) => model.degree[y.other]! - model.degree[x.other]! || x.other - y.other)
        .slice(0, opts.limit)
        .map(({ other, pair }) => {
          const d = directions.get(other) ?? new Set();
          return {
            ...pageAt(model, other),
            direction: d.size === 2 ? "both" : d.has("in") ? "in" : "out",
            types: pair.types.map((t) => payload.types[t]!),
          };
        }),
    });
  }
  return out;
}

export const TIMELINE_BUCKETS = ["day", "week", "month"] as const;
export type TimelineBucket = (typeof TIMELINE_BUCKETS)[number];

export interface Timeline {
  bucket: TimelineBucket;
  total_pages: number;
  periods: Array<{ start: string; created: number; created_by_ai: number; links_added: number; total_pages: number }>;
}

/**
 * Pages made (their first version: an import's is its commit's) and links first written, per day, week (from
 * Monday) or month in UTC, from `since` on, newest last; `total_pages` is how many existed at each period's end.
 * Only periods with something in them, at most `limit` of the newest.
 */
export function timeline(payload: GraphPayload, opts: { bucket: TimelineBucket; since?: number; limit: number }): Timeline {
  const { nodes, edges } = payload;
  const periods = new Map<number, { created: number; created_by_ai: number; links_added: number }>();
  const at = (start: number) => periods.get(start) ?? periods.set(start, { created: 0, created_by_ai: 0, links_added: 0 }).get(start)!;
  const since = opts.since ?? 0;
  let before = 0;
  for (let i = 0; i < nodes.id.length; i++) {
    const born = nodes.born[i]!;
    if (!born) continue;
    if (born < since) {
      before++;
      continue;
    }
    const p = at(periodStart(born, opts.bucket));
    p.created++;
    // Made by AI: its first version was the AI's.
    if (nodes.aiAt[i] && nodes.aiAt[i] === born) p.created_by_ai++;
  }
  for (let k = 0; k < edges.since.length; k++) if (edges.since[k]! >= since && edges.since[k]) at(periodStart(edges.since[k]!, opts.bucket)).links_added++;
  let running = before;
  const all = [...periods].sort((a, b) => a[0] - b[0]).map(([start, p]) => ({ start: isoOf(start), ...p, total_pages: (running += p.created) }));
  return { bucket: opts.bucket, total_pages: running, periods: all.slice(-opts.limit) };
}

/** The start of the UTC day, Monday-first week or month holding `seconds`, in seconds. */
export function periodStart(seconds: number, bucket: TimelineBucket): number {
  const d = new Date(seconds * 1000);
  const day = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate());
  if (bucket === "day") return day / 1000;
  if (bucket === "month") return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000;
  return (day - ((d.getUTCDay() + 6) % 7) * 86_400_000) / 1000;
}

const isoOf = (seconds: number) => new Date(seconds * 1000).toISOString();
