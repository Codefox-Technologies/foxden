import type { McpToolResult } from "@codefox/shared/mcp/server.ts";
import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import type { PageKind } from "@/lib/db/schema";
import { propertyFilter, readProperties, type PropertyValue } from "@/lib/doc/front-matter";
import { readableSpaceIds } from "@/lib/links/queries";
import { propertyMatch } from "@/lib/search/query";
import type { SpaceView } from "@/lib/spaces/access";
import type { McpCtx } from "./auth";
import { iso, json, NOT_FOUND_PAGE, pageUrl, refuse, str, viewerOf } from "./answer";
import { classificationsOf, NOT_MARKED } from "./classify";

/**
 * Entities as properties (build phase release 5, item 3; design §12): a page's front matter is what it is (`type:
 * company`, `status: active`, its `aliases`, `sources` and the day it was last `reviewed`), read back parsed by
 * `read_page` (`properties`), set by `edit_page`'s `set_properties`, and filtered by in `search` and `list_pages`
 * (`properties`). The filter reads the search index (`page_search.properties`, 0069), under the same rights as every
 * read: a page the caller cannot open is never matched or counted, and an agent's filter passes over a page whose
 * indexed version is credential-flagged, as its search does (§16.4). Well short of databases: no columns, no types,
 * no views of their own.
 */

export const PROPERTIES_PARAM = {
  type: "object",
  description:
    'Only pages whose front matter has each of these properties with one of its values, such as { "type": "company", "status": ["active", "prospect"] }. Any case; a list property matches when it holds the value, and a [[link]] by its title.',
} as const;

export const PROPERTIES_SAID =
  "properties (front matter, such as type: company) lists only the pages that have each property with one of its values, at any depth, flat, each with its parsed properties. ";

/** The most pages one filtered list answers. */
export const MAX_MATCHES = 500;

/** A doc's front matter, parsed, for `read_page`'s answer; nothing for a file or an artifact. */
export function propertiesField(kind: PageKind, markdown: string | null | undefined): { properties: Record<string, PropertyValue> } | Record<string, never> {
  return kind === "doc" ? { properties: readProperties(markdown ?? "") } : {};
}

/**
 * `list_pages` with `properties`: the space's live pages (under `parent_id`, at any depth) whose indexed front matter
 * matches, by title, each with its properties parsed; or null when no filter was sent, for the tree.
 */
export async function listPagesByProperties(ctx: McpCtx, space: SpaceView, args: Record<string, unknown>): Promise<McpToolResult | null> {
  if (args.properties === undefined) return null;
  const wanted = propertyFilter(args.properties);
  if (typeof wanted === "string") return refuse("invalid-argument", wanted);
  if (args.view !== undefined && str(args.view) !== "tree") return refuse("invalid-argument", 'properties filters the pages themselves: leave view out, or send "tree".');
  const viewer = viewerOf(ctx);
  const parentId = str(args.parent_id) || null;
  const under = parentId
    ? sql`AND ps.page_id IN (
        WITH RECURSIVE down AS (
          SELECT id FROM pages WHERE parent_id = ${parentId} AND space_id = ${space.id}
          UNION ALL
          SELECT c.id FROM pages c JOIN down ON c.parent_id = down.id
        ) SELECT id FROM down)`
    : sql``;
  if (parentId) {
    const [there] = (await getDb().execute(sql`SELECT 1 FROM pages WHERE id = ${parentId} AND space_id = ${space.id} AND trashed_at IS NULL`)) as unknown as unknown[];
    if (!there) return NOT_FOUND_PAGE();
  }
  const rows = (await getDb().execute(sql`
    SELECT p.id, p.title, p.kind, p.key, p.parent_id, ps.version, v.created_at, v.markdown
      FROM page_search ps
      JOIN pages p ON p.id = ps.page_id
      LEFT JOIN versions v ON v.page_id = ps.page_id AND v.number = ps.version
     WHERE ps.organisation_id = ${viewer.organisationId} AND ps.space_id = ${space.id} AND ps.space_id IN ${readableSpaceIds(viewer)}
       AND NOT ps.trashed AND p.trashed_at IS NULL
       ${ctx.user.kind === "agent" ? sql`AND NOT coalesce(v.credential_flagged, false)` : sql``}
       ${under}
       AND ${sql.join(
         Object.entries(wanted).map(([k, vs]) => propertyMatch(k, vs)),
         sql` AND `,
       )}
     ORDER BY lower(p.title), p.id
     LIMIT ${MAX_MATCHES + 1}`)) as unknown as Array<{ id: string; title: string; kind: PageKind; key: string | null; parent_id: string | null; version: number | null; created_at: Date | string | null; markdown: string | null }>;
  const shown = rows.slice(0, MAX_MATCHES);
  const marks = await classificationsOf(ctx.user.organisationId, shown.map((r) => r.id));
  return json({
    space: { id: space.id, slug: space.slug, name: space.name },
    properties: args.properties,
    pages: shown.map((r) => ({
      id: r.id,
      title: r.title,
      kind: r.kind,
      key: r.key,
      parent_id: r.parent_id,
      ...propertiesField(r.kind, r.markdown),
      classification: marks.get(r.id) ?? NOT_MARKED,
      latest_version: r.version,
      changed_at: r.created_at ? iso(new Date(r.created_at)) : null,
      url: pageUrl(r.id),
    })),
    listed: shown.length,
    truncated: rows.length > MAX_MATCHES,
  });
}
