import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { unlinkedMentions, MAX_LIMIT as MENTIONS_MAX } from "@/lib/graph/suggestions";
import { unresolvedLinks, type UnresolvedLink } from "@/lib/links/queries";
import { getPage } from "@/lib/pages/queries";
import { listSpaces } from "@/lib/spaces/access";
import type { McpCtx } from "./auth";
import { findSpace, flaggedPages, int, json, refuse, str, viewerOf, type Tool } from "./answer";

/**
 * What a space's graph is missing, on `space_map` (the agent build, release 3 §7 item 7): the unlinked mentions the
 * graph screen's Tend finds (`unlinkedMentions`, lib/graph/suggestions.ts) and the links written to pages that do not
 * exist yet (`unresolvedLinks`, lib/links/queries.ts), both already built for the screens and computed under the
 * reader's access there, so a page they cannot read is no target, no mention, no snippet and no count.
 *
 * An option on `space_map` rather than new tools: both are what a scope lacks, beside the `unlinked` pages space_map
 * already lists, over the same `space` and `under`; one optional parameter adds no tool to every caller's list (the
 * agent build's release 4 cuts the list to about ten), and release 4's one `graph` tool takes space_map with it.
 */

export const LINK_GAPS = ["unlinked_mentions", "missing_pages"] as const;
type Gap = (typeof LINK_GAPS)[number];

/** Linking pages shown per missing page. */
const LINKED_FROM = 5;

/** An agent is told such a link exists, never its sentence, when the linking page's version is flagged (§16.4). */
const WITHHELD = { context: null, heading: null, withheld: "credential-flagged" } as const;

/** The live pages under `pageId`, and it. */
async function branch(pageId: string): Promise<Set<string>> {
  const rows = (await getDb().execute(sql`
    WITH RECURSIVE down AS (
      SELECT id FROM pages WHERE id = ${pageId}
      UNION ALL SELECT p.id FROM pages p JOIN down ON p.parent_id = down.id WHERE p.trashed_at IS NULL
    )
    SELECT id FROM down`)) as unknown as Array<{ id: string }>;
  return new Set(rows.map((r) => r.id));
}

async function gaps(ctx: McpCtx, want: Set<Gap>, scope: { spaceId?: string; under?: Set<string>; limit: number }) {
  const viewer = viewerOf(ctx);
  const inBranch = (id: string) => !scope.under || scope.under.has(id);
  const out: Record<string, unknown> = {};
  if (want.has("unlinked_mentions")) {
    const found = await unlinkedMentions(getDb(), viewer, { spaceId: scope.spaceId, limit: Math.min(scope.limit, MENTIONS_MAX) });
    // In a branch: a page of it named elsewhere, or a page of it naming another, without a link.
    out.unlinked_mentions = found.flatMap((s) => {
      const mentions = inBranch(s.target.id) ? s.mentions : s.mentions.filter((m) => inBranch(m.id));
      return mentions.length
        ? [{ page_id: s.target.id, title: s.target.title, mentioned_in: mentions.map((m) => ({ page_id: m.id, title: m.title, snippet: m.snippet })) }]
        : [];
    });
  }
  if (want.has("missing_pages")) {
    const spaces = scope.spaceId ? [scope.spaceId] : (await listSpaces(getDb(), viewer)).map((s) => s.id);
    const all: UnresolvedLink[] = [];
    for (const id of spaces) all.push(...((await unresolvedLinks(getDb(), viewer, id)) ?? []));
    // One entry per title and space it would be made in, the most linked first.
    const byTitle = new Map<string, UnresolvedLink>();
    for (const u of all) {
      const from = u.from.filter((f) => inBranch(f.page.id));
      if (!from.length) continue;
      const k = `${u.space.id}\n${u.title.toLowerCase()}`;
      const seen = byTitle.get(k);
      byTitle.set(k, seen ? { ...seen, from: [...seen.from, ...from] } : { ...u, from });
    }
    const ranked = [...byTitle.values()].sort((a, b) => b.from.length - a.from.length || a.title.localeCompare(b.title));
    const shown = ranked.slice(0, scope.limit);
    const flagged = ctx.user.kind === "agent" ? await flaggedPages(shown.flatMap((u) => u.from.slice(0, LINKED_FROM).map((f) => f.page.id))) : new Set<string>();
    out.missing_pages = shown.map((u) => ({
      title: u.title,
      space: u.space,
      links: u.from.length,
      linked_from: u.from.slice(0, LINKED_FROM).map((f) => ({
        page_id: f.page.id,
        title: f.page.title,
        space: f.page.space,
        ...(flagged.has(f.page.id) ? WITHHELD : { context: f.context, heading: f.heading }),
      })),
    }));
    out.missing_pages_total = ranked.length;
  }
  return out;
}

/** `space_map` with `include`: the scope's map, then what it is missing. */
export function withLinkGaps(map: Tool): Tool {
  const schema = map.def.inputSchema as { properties: Record<string, unknown> };
  return {
    ...map,
    def: {
      ...map.def,
      description:
        map.def.description +
        ' include adds what the scope is missing: "unlinked_mentions" (pages whose title another page writes without a link, each with where and the snippet: link them with link_pages) ' +
        'and "missing_pages" (links written to pages that do not exist yet, each with the pages that link it: write the page, or fix the link).',
      inputSchema: {
        ...map.def.inputSchema,
        properties: {
          ...schema.properties,
          include: {
            type: "array",
            items: { type: "string", enum: [...LINK_GAPS] },
            description: 'What the scope is missing to add to the map: "unlinked_mentions", "missing_pages", or both.',
          },
        },
      },
    },
    handler: async (ctx, args) => {
      const { include, ...rest } = args;
      if (include !== undefined && (!Array.isArray(include) || include.some((x) => !(LINK_GAPS as readonly string[]).includes(x as string)))) {
        return refuse("invalid-argument", `include is a list of ${LINK_GAPS.map((g) => `"${g}"`).join(" and ")}.`);
      }
      const answer = await map.handler(ctx, rest);
      const want = new Set((include ?? []) as Gap[]);
      if (!want.size || answer.isError) return answer;
      const limit = int(args.limit, "limit", { min: 1, max: 100, fallback: 20 }) as number;
      const space = args.space !== undefined ? await findSpace(ctx, str(args.space)) : null;
      const under = args.under !== undefined ? await getPage(getDb(), viewerOf(ctx), str(args.under)) : null;
      const found = await gaps(ctx, want, { spaceId: space?.id ?? under?.spaceId, under: under ? await branch(under.id) : undefined, limit });
      return json({ ...(answer.structuredContent as Record<string, unknown>), ...found });
    },
  };
}
