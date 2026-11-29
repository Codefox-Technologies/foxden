import { sql } from "drizzle-orm";
import { getDb } from "@/lib/db/client";
import { isLegacyRef } from "@/lib/ai-sessions/segment";
import { openCursor, sealCursor } from "@/lib/changes/cursor";
import { CHANGE_CHANNELS, CHANGES_DEFAULT, CHANGES_MAX, lastNumbered, newestChange, readChanges, type Change, type ChangeFilters } from "@/lib/changes/feed";
import { getPage } from "@/lib/pages/queries";
import type { McpCtx } from "./auth";
import { findSpace, int, iso, json, NOT_FOUND_PAGE, NOT_FOUND_SPACE, pageUrl, refuse, str, viewerOf, type Tool } from "./answer";

/**
 * `changes` (the agent build, release 3 §7 item 5): what changed since the caller's cursor, in one call where an
 * agent keeping a wiki used to list a space and read every page's history (about 21 calls for 500 pages through the
 * gateway's batches). The feed and its rights are lib/changes/feed.ts's; the cursor is lib/changes/cursor.ts's.
 */

const READ = { readOnlyHint: true, openWorldHint: false } as const;

const STARTED =
  "No cursor: this starts from now and lists nothing earlier. Keep the cursor and send it next time to hear what changes from here; " +
  "list_pages' changed_at and latest_version say when each page last changed.";

const out = (c: Change) => ({
  change: c.change,
  page_id: c.pageId,
  title: c.title,
  kind: c.kind,
  space: c.space,
  ...(c.version !== null
    ? {
        version: c.version,
        size:
          c.kind === "doc"
            ? { chars: c.size, chars_before: c.sizeBefore, lines_added: c.linesAdded, lines_removed: c.linesRemoved }
            : { bytes: c.size, bytes_before: c.sizeBefore },
      }
    : {}),
  by: c.by,
  how: c.channel,
  ...(c.sessionId && !isLegacyRef(c.sessionId) ? { session_id: c.sessionId } : {}),
  at: iso(c.at),
  ...(c.renamed ? { renamed: c.renamed } : {}),
  ...(c.moved
    ? { moved: { ...(c.moved.betweenSpaces ? { from_space: c.moved.fromSpace } : {}), from_parent_id: c.moved.fromParentId, to_parent_id: c.moved.toParentId } }
    : {}),
  url: pageUrl(c.pageId),
});

/** The person or agent identity a `person` filter names, by id or address, in the caller's organisation. */
async function personOf(organisationId: string, ref: string): Promise<string | null> {
  const [row] = (await getDb().execute(sql`
    SELECT id FROM users WHERE organisation_id = ${organisationId} AND (id = ${ref} OR lower(email) = lower(${ref})) LIMIT 1`)) as unknown as Array<{ id: string }>;
  return row?.id ?? null;
}

export const changesTool: Tool = {
  def: {
    name: "changes",
    title: "What changed",
    description:
      "Everything you can read that changed since your cursor, oldest first: each page created or edited (its version, its size before and after, the lines it added and took out), " +
      "renamed, moved, trashed or restored, with who did it (by: a person or an agent), how (editor on screen, mcp, import, sync, restore, proposal, rename, render) and when. " +
      "Keep the cursor it answers and send it next time; with none it starts from now and lists nothing earlier. has_more: call again with the cursor. " +
      "Narrow with space, under (a page and the pages under it), person, channel and session (an AI session's id).",
    inputSchema: {
      type: "object",
      properties: {
        cursor: { type: "string", description: "The cursor your last call answered. Leave it out to start from now." },
        space: { type: "string", description: "Only changes in this space (its id or slug), a move out of it included." },
        under: { type: "string", description: "A page's id: only changes to it and the pages under it." },
        person: { type: "string", description: "Only changes by this person or agent: their id (by[].id) or address." },
        channel: { type: "string", enum: [...CHANGE_CHANNELS], description: "Only changes made this way." },
        session: { type: "string", description: "Only changes in this AI session (the session_id save_page and page_history give)." },
        limit: { type: "integer", minimum: 1, maximum: CHANGES_MAX, description: `How many changes (default ${CHANGES_DEFAULT}).` },
      },
      additionalProperties: false,
    },
    annotations: READ,
  },
  handler: async (ctx: McpCtx, args) => {
    const limit = int(args.limit, "limit", { min: 1, max: CHANGES_MAX, fallback: CHANGES_DEFAULT });
    if (typeof limit === "string") return refuse("invalid-argument", limit);
    const org = ctx.user.organisationId;
    const filters: ChangeFilters = {};
    if (args.space !== undefined) {
      const space = await findSpace(ctx, str(args.space));
      if (!space) return NOT_FOUND_SPACE();
      filters.spaceId = space.id;
    }
    if (args.under !== undefined) {
      const under = await getPage(getDb(), viewerOf(ctx), str(args.under));
      if (!under) return NOT_FOUND_PAGE();
      filters.underId = under.id;
    }
    if (args.person !== undefined) {
      const person = await personOf(org, str(args.person));
      if (!person) return refuse("invalid-argument", "There is nobody in this organisation with that id or address. by[].id in a change is a person's or an agent's id.");
      filters.personId = person;
    }
    if (args.channel !== undefined) {
      if (!(CHANGE_CHANNELS as readonly string[]).includes(str(args.channel))) return refuse("invalid-argument", `channel is one of ${CHANGE_CHANNELS.join(", ")}.`);
      filters.channel = str(args.channel);
    }
    if (args.session !== undefined) filters.sessionId = str(args.session);

    const now = async () => sealCursor(org, await newestChange(getDb(), org));
    const sent = str(args.cursor);
    if (!sent) return json({ changes: [], cursor: await now(), has_more: false, started: "now", message: STARTED });
    const after = openCursor(org, sent);
    if (after === null) {
      return refuse("invalid-cursor", "That is not a cursor changes gave you here (or the server's secret has changed since). Start again from now with the cursor in this answer.", { cursor: await now() });
    }
    if (after > (await lastNumbered(getDb()))) {
      return refuse("invalid-cursor", "That cursor is from after this Library's database was put back from a backup, so it may have passed changes made since. Start again from now with the cursor in this answer, and check list_pages' changed_at for what you may have missed.", { cursor: await now() });
    }
    const read = await readChanges(getDb(), viewerOf(ctx), { after, limit: limit as number, filters });
    return json({ changes: read.changes.map(out), cursor: sealCursor(org, read.next), has_more: read.hasMore });
  },
};

/**
 * `list_pages`' `latest_version` and `changed_at` per page (release 3 §7 item 8), for pages the caller already reads:
 * the base_version a save needs and when the page last had a version (its creation, for a page with none yet).
 */
export async function latestOfPages(organisationId: string, ids: string[]): Promise<Map<string, { latest_version: number | null; changed_at: string }>> {
  if (!ids.length) return new Map();
  const rows = (await getDb().execute(sql`
    SELECT p.id, p.created_at, v.number, v.created_at AS version_at
      FROM pages p
      LEFT JOIN LATERAL (SELECT number, created_at FROM versions WHERE page_id = p.id ORDER BY number DESC LIMIT 1) v ON true
     WHERE p.organisation_id = ${organisationId} AND p.id = ANY(${sql.param([...new Set(ids)])}::text[])`)) as unknown as Array<{
    id: string;
    created_at: Date | string;
    number: number | null;
    version_at: Date | string | null;
  }>;
  return new Map(rows.map((r) => [r.id, { latest_version: r.number, changed_at: iso(new Date(r.version_at ?? r.created_at)) }]));
}
