import { PATH_MAX_STEPS } from "@/lib/graph/walk";
import { TIMELINE_BUCKETS } from "@/lib/graph/stats";
import { refuse, type Tool } from "./answer";
import { LINK_GAPS } from "./link-gaps";

/**
 * `graph` (build phase release 4, item 1): the link graph's seven reads behind one tool with an `action`, so a fresh
 * agent learns one graph tool beside `related` instead of seven. Each action runs a read of its own (its handler, with
 * its access rules and its answer), named here as it was when it was a tool too; those names are no
 * longer tools, and `graph` is the only way to them. An argument the action does not take is refused, naming the ones
 * it does.
 */

/** Each action, and the name of the read (an unlisted `Tool`) whose code it runs. */
export const GRAPH_ACTIONS = {
  backlinks: "backlinks",
  path: "path_between",
  map: "space_map",
  overview: "graph_overview",
  orphans: "graph_orphans",
  search: "graph_search",
  timeline: "graph_timeline",
} as const;

export type GraphAction = keyof typeof GRAPH_ACTIONS;
const ACTIONS = Object.keys(GRAPH_ACTIONS) as GraphAction[];

/** Every argument any action takes, described once for all of them. */
export const GRAPH_PARAMS: Record<string, Record<string, unknown>> = {
  page_id: { type: "string", description: "backlinks: the page whose backlinks to list." },
  from_page_id: { type: "string", description: "path: one page's id." },
  to_page_id: { type: "string", description: "path: the other page's id." },
  max_steps: { type: "integer", minimum: 1, maximum: PATH_MAX_STEPS, description: `path: the most links to follow (default ${PATH_MAX_STEPS}).` },
  space: { type: "string", description: "map, overview, orphans, search, timeline: one space (id or slug); omit it for every space you can read." },
  under: { type: "string", description: "map: a page's id, to map it and the pages under it." },
  include: { type: "array", items: { type: "string", enum: [...LINK_GAPS] }, description: 'map: what the scope is missing to add, "unlinked_mentions", "missing_pages", or both.' },
  query: { type: "string", description: "search: the words to find; every one must match." },
  neighbours: { type: "integer", minimum: 0, maximum: 25, description: "search: neighbours per hit, best connected first (default 10)." },
  bucket: { type: "string", enum: [...TIMELINE_BUCKETS], description: "timeline: the period (default week)." },
  since: { type: "string", description: "timeline: an ISO date or time to count from." },
  offset: { type: "integer", minimum: 0, description: "backlinks, orphans: how many to skip (default 0)." },
  limit: {
    type: "integer",
    minimum: 1,
    description: "How many: backlinks' linking pages and orphans (default 50, at most 100), map's and overview's hubs (default 20, at most 100), search's hits (default 10, at most 20), timeline's periods (default 52, at most 366).",
  },
};

/** The one tool, routed to the reads found by name in `reads`. */
export function graphTool(reads: Tool[]): Tool {
  const target = new Map(ACTIONS.map((action) => [action, reads.find((t) => t.def.name === GRAPH_ACTIONS[action])!]));
  for (const [action, tool] of target) if (!tool) throw new Error(`graph's ${action} needs the ${GRAPH_ACTIONS[action]} tool.`);
  const takes = (action: GraphAction) => Object.keys((target.get(action)!.def.inputSchema as { properties?: object }).properties ?? {});
  return {
    def: {
      name: "graph",
      title: "The link graph",
      description:
        "The link graph's reads in one tool: send action and that action's arguments. Only pages you can read. " +
        "backlinks (page_id): the pages that link to a page, each link with its sentence, so you see what a change may make wrong. " +
        "path (from_page_id, to_page_id): the shortest chain of links between two pages, each hop with its sentence. " +
        "map (space or under; neither for everything): where to start, its hubs, its unlinked pages, its parts and the links between them; include adds its unlinked mentions and missing pages. " +
        "overview (space): pages, links, hubs and agent-written pages in numbers. orphans (space): the pages nothing connects, oldest first. " +
        "search (query): a search answered as a graph, each hit with its neighbours. timeline (space, bucket, since): how the graph grew. " +
        "related reads one page's neighbourhood; link_pages and unlink_pages change one link.",
      inputSchema: {
        type: "object",
        properties: { action: { type: "string", enum: [...ACTIONS], description: "Which read: backlinks, path, map, overview, orphans, search or timeline." }, ...GRAPH_PARAMS },
        required: ["action"],
        additionalProperties: false,
      },
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    handler: async (ctx, args) => {
      const { action, ...rest } = args;
      if (typeof action !== "string" || !(ACTIONS as string[]).includes(action)) return refuse("invalid-argument", `action is one of ${ACTIONS.join(", ")}.`);
      const allowed = takes(action as GraphAction);
      const stray = Object.keys(rest).filter((k) => rest[k] !== undefined && !allowed.includes(k));
      if (stray.length) return refuse("invalid-argument", `${action} takes ${allowed.length ? allowed.join(", ") : "no arguments"}; leave out ${stray.join(", ")}.`);
      return target.get(action as GraphAction)!.handler(ctx, rest);
    },
  };
}
