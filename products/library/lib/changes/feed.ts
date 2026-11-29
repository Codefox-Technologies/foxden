/**
 * The changes feed (the agent build, release 3 §7 item 5; MCP's `changes`): what changed in an organisation after a
 * place in `page_changes` (0056), oldest first, under the reader's own access.
 *
 * - **Rights as `read_page`.** A row is the reader's only when they can open the page now (its space is readable,
 *   in the trash or not) and could read the space it changed in: a change made in a space they cannot read never
 *   shows, even once its page has moved where they can. A version a move without its history dropped took its row
 *   with it (0056's keys), so that history is not told either. Nothing they cannot read is listed, counted or named.
 * - **Bounded work.** At most `CHANGES_SCAN` rows are looked at a call, readable or not, so a reader who sees little of
 *   a busy organisation never waits on all of it; the cursor moves past what was looked at (it is sealed, so that
 *   says nothing), and `hasMore` asks for another call.
 * - **The frontier** is the newest numbered row, read in the same statement as the rows, so a change committing
 *   meanwhile is either in this answer or after its cursor, never between.
 *
 * SEAM for signed webhooks: they follow on the suite's event feed (AGENTS.md "Suite events"). Library's event would be
 * one entry in `SUITE_EVENT_CATALOGUE` carrying a row's ids (page, version, change), pushed from these rows in `pos`
 * order by a delivery job that keeps its own cursor here, so a subscriber hears exactly what this feed lists.
 */
import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import type { PageChangeKind, PageKind } from "@/lib/db/schema";
import { readableSpaceIds } from "@/lib/links/queries";
import type { Viewer } from "@/lib/spaces/access";

export const CHANGES_DEFAULT = 100;
export const CHANGES_MAX = 500;
/** Rows looked at in one call, readable or not. */
export const CHANGES_SCAN = 5_000;

/** The channels a change can name: a version's (`VersionChannel`), and `editor` or `mcp` for a page change. */
export const CHANGE_CHANNELS = ["editor", "mcp", "import", "sync", "restore", "proposal", "rename", "render"] as const;

export interface ChangeFilters {
  /** Changes made in this space, or a move out of it. */
  spaceId?: string;
  /** Changes to this page and the pages under it now. */
  underId?: string;
  /** Changes by this person or agent identity. */
  personId?: string;
  channel?: string;
  /** Changes in this AI session. */
  sessionId?: string;
}

export interface Change {
  pos: number;
  change: PageChangeKind;
  pageId: string;
  title: string;
  kind: PageKind;
  /** Where it changed: for a move between spaces, the space it went to. */
  space: { id: string; slug: string; name: string };
  version: number | null;
  size: number | null;
  sizeBefore: number | null;
  linesAdded: number | null;
  linesRemoved: number | null;
  by: Array<{ id: string | null; name: string; kind: "person" | "agent" }>;
  channel: string | null;
  sessionId: string | null;
  at: Date;
  renamed: { from: string; to: string } | null;
  /** A move: its parents, and for a move between spaces the space it left (null when the reader cannot read it). */
  moved: { fromSpace: { id: string; slug: string; name: string } | null; betweenSpaces: boolean; fromParentId: string | null; toParentId: string | null } | null;
}

export interface ChangesRead {
  changes: Change[];
  /** The place to read from next. */
  next: number;
  hasMore: boolean;
}

type Row = {
  frontier: string | number;
  seen: number;
  seen_last: string | number | null;
  pos: string | number | null;
  change: PageChangeKind;
  page_id: string;
  space_id: string;
  version: number | null;
  actor_ids: string[];
  channel: string | null;
  mcp_session_id: string | null;
  size: string | number | null;
  size_before: string | number | null;
  lines_added: number | null;
  lines_removed: number | null;
  from_space_id: string | null;
  detail: Record<string, unknown>;
  created_at: Date | string;
  title: string;
  kind: PageKind;
  slug: string;
  space_name: string;
  imported_author: string | null;
};

const num = (v: string | number | null) => (v === null ? null : Number(v));

/** The newest numbered change of the organisation: where a reader with no cursor starts. */
export async function newestChange(db: DbOrTx, organisationId: string): Promise<number> {
  const [row] = (await db.execute(sql`
    SELECT coalesce(max(pos), 0) AS pos FROM page_changes WHERE organisation_id = ${organisationId} AND pos IS NOT NULL`)) as unknown as Array<{ pos: string | number }>;
  return Number(row?.pos ?? 0);
}

/** The highest place ever given, for any organisation: a cursor past it is from a database since restored from a backup. */
export async function lastNumbered(db: DbOrTx): Promise<number> {
  const [row] = (await db.execute(sql`SELECT last_value, is_called FROM page_changes_pos`)) as unknown as Array<{ last_value: string | number; is_called: boolean }>;
  return row?.is_called ? Number(row.last_value) : 0;
}

/** What changed after `after` that the viewer may read, at most `limit` of it, oldest first. */
export async function readChanges(db: DbOrTx, viewer: Viewer, input: { after: number; limit: number; filters?: ChangeFilters }): Promise<ChangesRead> {
  const f = input.filters ?? {};
  const org = viewer.organisationId;
  const rows = (await db.execute(sql`
    WITH RECURSIVE sub AS (
      SELECT id FROM pages WHERE id = ${f.underId ?? null} AND organisation_id = ${org}
      UNION ALL SELECT c.id FROM pages c JOIN sub ON c.parent_id = sub.id
    ),
    frontier AS (
      SELECT coalesce(max(pos), 0) AS pos FROM page_changes WHERE organisation_id = ${org} AND pos IS NOT NULL
    ),
    scan AS (
      SELECT * FROM page_changes
       WHERE organisation_id = ${org} AND pos IS NOT NULL AND pos > ${input.after} AND pos <= (SELECT pos FROM frontier)
       ORDER BY pos LIMIT ${CHANGES_SCAN}
    ),
    seen AS (SELECT count(*)::int AS n, max(pos) AS last FROM scan),
    hits AS (
      SELECT c.pos, c.change, c.page_id, c.space_id, c.version, c.actor_ids, c.channel, c.mcp_session_id, c.size, c.size_before,
             c.lines_added, c.lines_removed, c.from_space_id, c.detail, c.created_at,
             p.title, p.kind, s.slug, s.name AS space_name, v.imported_author
        FROM scan c
        JOIN pages p ON p.id = c.page_id
        JOIN spaces s ON s.id = c.space_id
        LEFT JOIN versions v ON v.id = c.version_id
       WHERE p.space_id IN ${readableSpaceIds(viewer)} AND c.space_id IN ${readableSpaceIds(viewer)}
         AND (${f.spaceId ?? null}::text IS NULL OR c.space_id = ${f.spaceId ?? null} OR c.from_space_id = ${f.spaceId ?? null})
         AND (${f.underId ?? null}::text IS NULL OR c.page_id IN (SELECT id FROM sub))
         AND (${f.personId ?? null}::text IS NULL OR ${f.personId ?? null} = ANY(c.actor_ids))
         AND (${f.channel ?? null}::text IS NULL OR c.channel = ${f.channel ?? null})
         AND (${f.sessionId ?? null}::text IS NULL OR c.mcp_session_id = ${f.sessionId ?? null})
       ORDER BY c.pos LIMIT ${input.limit + 1}
    )
    SELECT f.pos AS frontier, seen.n AS seen, seen.last AS seen_last, h.*
      FROM frontier f CROSS JOIN seen LEFT JOIN hits h ON true
     ORDER BY h.pos`)) as unknown as Row[];

  const head = rows[0]!;
  const found = rows.filter((r) => r.pos !== null);
  const page = found.slice(0, input.limit);
  // More readable rows than asked for; or the scan stopped short of the frontier; or caught up, at the frontier.
  const hasMore = found.length > input.limit || head.seen >= CHANGES_SCAN;
  const next = found.length > input.limit ? num(page[page.length - 1]!.pos)! : head.seen >= CHANGES_SCAN ? num(head.seen_last)! : Math.max(input.after, Number(head.frontier));

  const actorIds = [...new Set(page.flatMap((r) => r.actor_ids))];
  const people = actorIds.length
    ? ((await db.execute(sql`
        SELECT id, name, kind FROM users WHERE organisation_id = ${org} AND id = ANY(${sql.param(actorIds)}::text[])`)) as unknown as Array<{ id: string; name: string; kind: "person" | "agent" }>)
    : [];
  const who = new Map(people.map((p) => [p.id, p]));
  const fromIds = [...new Set(page.flatMap((r) => (r.from_space_id ? [r.from_space_id] : [])))];
  const fromSpaces = fromIds.length
    ? ((await db.execute(sql`
        SELECT id, slug, name FROM spaces WHERE id = ANY(${sql.param(fromIds)}::text[]) AND id IN ${readableSpaceIds(viewer)}`)) as unknown as Array<{ id: string; slug: string; name: string }>)
    : [];
  const readableFrom = new Map(fromSpaces.map((s) => [s.id, s]));

  return {
    next,
    hasMore,
    changes: page.map((r) => {
      const fromSpace = r.from_space_id ? (readableFrom.get(r.from_space_id) ?? null) : null;
      const d = r.detail as { from?: string; to?: string; from_parent_id?: string | null; to_parent_id?: string | null };
      return {
        pos: num(r.pos)!,
        change: r.change,
        pageId: r.page_id,
        title: r.title,
        kind: r.kind,
        space: { id: r.space_id, slug: r.slug, name: r.space_name },
        version: r.version,
        size: num(r.size),
        sizeBefore: num(r.size_before),
        linesAdded: r.lines_added,
        linesRemoved: r.lines_removed,
        by: [
          ...r.actor_ids.map((id) => ({ id, name: who.get(id)?.name ?? "Someone", kind: who.get(id)?.kind ?? ("person" as const) })),
          ...(r.imported_author ? [{ id: null, name: `${r.imported_author} (imported)`, kind: "person" as const }] : []),
        ],
        channel: r.channel,
        sessionId: r.mcp_session_id,
        at: new Date(r.created_at),
        renamed: r.change === "renamed" ? { from: String(d.from), to: String(d.to) } : null,
        moved:
          r.change === "moved"
            ? {
                betweenSpaces: r.from_space_id !== null,
                fromSpace,
                // The parent it left is in the space it left: named only when that space is readable.
                fromParentId: r.from_space_id && !fromSpace ? null : (d.from_parent_id ?? null),
                toParentId: d.to_parent_id ?? null,
              }
            : null,
      };
    }),
  };
}
