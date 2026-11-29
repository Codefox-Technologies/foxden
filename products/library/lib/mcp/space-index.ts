import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { getDb } from "@/lib/db/client";
import { LOG_DEFAULT, LOG_MAX, spaceIndex, spaceLog } from "@/lib/pages/space-index";
import type { SpaceView } from "@/lib/spaces/access";
import type { McpCtx } from "./auth";
import { int, json, NOT_FOUND_SPACE, pageUrl, refuse, str, viewerOf } from "./answer";

/**
 * `list_pages`' views of a space (build phase release 5, item 2; lib/pages/space-index.ts): its automatic index and
 * log. An option on the tool that already lists a space's pages, under the same rights, rather than a tool of its own:
 * one more tool would grow the list every client loads, which release 4 is shrinking, and an agent that reads a space's
 * tree already knows list_pages.
 */

export const VIEWS = ["tree", "index", "log"] as const;

export const VIEW_PARAMS = {
  view: {
    type: "string",
    enum: [...VIEWS],
    description:
      'What to list: "tree" (the default), "index" (the pages by section, each with a one-line summary: its description property or first sentence) or "log" (what changed and who, newest first). ' +
      "Both are made from the space's versions, never kept by hand.",
  },
  limit: { type: "integer", minimum: 1, maximum: LOG_MAX, description: `With view "log": how many entries (default ${LOG_DEFAULT}).` },
  before: { type: "string", description: 'With view "log": the next the last answer gave, for the entries older than it.' },
} as const;

export const VIEW_SAID =
  'view "index" gives the space\'s index (pages by section, each with a one-line summary) and view "log" its log (each version: page, who, person or agent, when, note), newest first; ' +
  "both are made from its versions, so never keep an index page by hand. ";

/** The answer for a view other than the tree, or null for the tree, which list_pages answers itself. */
export async function listPagesView(ctx: McpCtx, space: SpaceView, args: Record<string, unknown>): Promise<McpToolResult | null> {
  const view = args.view === undefined ? "tree" : str(args.view);
  if (!(VIEWS as readonly string[]).includes(view)) return refuse("invalid-argument", `view is ${VIEWS.map((v) => `"${v}"`).join(", ")}.`);
  if (view === "tree") return null;
  const viewer = viewerOf(ctx);
  const at = { id: space.id, slug: space.slug, name: space.name };
  if (view === "index") {
    const index = await spaceIndex(getDb(), viewer, space.id);
    if (!index) return NOT_FOUND_SPACE();
    return json({
      space: at,
      view,
      sections: index.sections.map((s) => ({ ...s, ...(s.page_id ? { url: pageUrl(s.page_id) } : {}) })),
      pages: index.pages,
      truncated: index.truncated,
    });
  }
  const limit = int(args.limit, "limit", { min: 1, max: LOG_MAX, fallback: LOG_DEFAULT });
  if (typeof limit === "string") return refuse("invalid-argument", limit);
  const log = await spaceLog(getDb(), viewer, space.id, { limit, before: args.before === undefined ? null : str(args.before) });
  if (log === "invalid") return refuse("invalid-argument", 'before is the next a "log" answer gave; send it as it came, or leave it out for the newest.');
  if (!log) return NOT_FOUND_SPACE();
  return json({ space: at, view, entries: log.entries, next: log.next });
}
