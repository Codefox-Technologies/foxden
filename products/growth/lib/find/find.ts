import { sql, type SQL } from "drizzle-orm";
import { escapeLike } from "@/lib/audience/email";
import type { User } from "@/lib/auth/session";
import type { DbOrTx } from "@/lib/db/client";

/**
 * Find anything: a record of any kind by its name. It lists exactly the rows a person could open from the kind's own
 * list, and nothing a list hides (journeys' carrier campaigns: `onlyCampaigns`). It never reads or answers a
 * message's words, only a name. A post's name that Growth made from its words is message text too: it is kept as
 * `posts.name_made` and never read.
 * Everyone who can use Growth sees every row of these kinds; a kind with private rows says so in its `visible`.
 */

export const FIND_LIMIT = 8;
export const FIND_QUERY_MAX = 200;

export type FindKind = "campaign" | "template" | "journey" | "post" | "page" | "form" | "blog_post" | "sequence" | "segment" | "plan";

export interface FoundRecord {
  kind: FindKind;
  id: string;
  name: string;
  /** The kind's own state, or live, archived, waiting, off, draft. */
  state: string;
  /** UTC. */
  day: string;
  archived: boolean;
  path: string;
}

interface KindEntry {
  kind: FindKind;
  from: SQL;
  name: SQL;
  state: SQL;
  archived: SQL;
  base: string;
  /** The rows a kind's own list leaves out, always. */
  where?: SQL;
  /** `false` leaves the kind out for them. */
  visible?: (viewer: User) => SQL | false;
}

export const FIND_KINDS: readonly KindEntry[] = [
  {
    kind: "campaign",
    from: sql`campaigns t`,
    name: sql`t.name`,
    state: sql`t.state`,
    archived: sql`false`,
    base: "/campaigns",
    // A journey's emails ride on carrier campaigns (`onlyCampaigns`, lib/campaigns/only.ts): the Campaigns list never shows them.
    where: sql`t.journey_id IS NULL`,
  },
  {
    kind: "template",
    from: sql`templates t`,
    name: sql`t.name`,
    state: sql`CASE WHEN t.archived_at IS NULL THEN 'live' ELSE 'archived' END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/templates",
  },
  {
    kind: "journey",
    from: sql`journeys t`,
    name: sql`t.name`,
    // As the Journeys list marks it: a version waiting for a person reads waiting, unless the journey is archived.
    state: sql`CASE WHEN t.state = 'archived' THEN 'archived'
      WHEN EXISTS (SELECT 1 FROM journey_versions w WHERE w.journey_id = t.id AND w.state = 'waiting') THEN 'waiting' ELSE t.state END`,
    archived: sql`t.state = 'archived'`,
    base: "/journeys",
  },
  {
    kind: "post",
    from: sql`posts t`,
    name: sql`t.name`,
    state: sql`t.state`,
    archived: sql`false`,
    base: "/posts",
    where: sql`t.name <> '' AND NOT t.name_made`,
  },
  {
    kind: "page",
    from: sql`pages t`,
    name: sql`t.name`,
    // PageState (lib/pages/words.ts) without `changed`, which compares documents.
    state: sql`CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
      WHEN EXISTS (SELECT 1 FROM page_versions w WHERE w.page_id = t.id AND w.asked_at IS NOT NULL AND w.answered_at IS NULL) THEN 'waiting'
      WHEN t.live_version_id IS NOT NULL THEN 'live' ELSE 'draft' END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/pages",
  },
  {
    kind: "form",
    from: sql`forms t`,
    name: sql`t.name`,
    // As the Forms list marks it (formStateMark): archived, switched off with an ask open (waiting), switched off, or live.
    state: sql`CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
      WHEN t.switched_off_at IS NOT NULL AND t.asked_at IS NOT NULL THEN 'waiting'
      WHEN t.switched_off_at IS NOT NULL THEN 'off' ELSE 'live' END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/forms",
  },
  {
    kind: "blog_post",
    from: sql`blog_posts t`,
    name: sql`t.headline`,
    // The blog's states (lib/blog/posts.ts) without `changed`, which compares documents.
    state: sql`CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
      WHEN EXISTS (SELECT 1 FROM blog_post_versions w WHERE w.post_id = t.id AND w.asked_at IS NOT NULL AND w.answered_at IS NULL) THEN 'waiting'
      WHEN t.scheduled_version_id IS NOT NULL AND t.scheduled_for IS NOT NULL AND t.live_version_id IS NULL THEN 'scheduled'
      WHEN t.live_version_id IS NOT NULL THEN 'live' ELSE 'draft' END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/blog",
  },
  {
    kind: "sequence",
    from: sql`sequences t`,
    name: sql`t.name`,
    // As the Outreach list marks it (sequenceMark): a version waiting for a person reads waiting, unless it is archived.
    state: sql`CASE WHEN t.archived_at IS NOT NULL THEN 'archived'
      WHEN t.state <> 'archived' AND EXISTS (SELECT 1 FROM sequence_versions w WHERE w.sequence_id = t.id AND w.state = 'waiting') THEN 'waiting' ELSE t.state END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/outreach",
  },
  {
    kind: "segment",
    from: sql`segments t`,
    name: sql`t.name`,
    state: sql`CASE WHEN t.archived_at IS NULL THEN 'live' ELSE 'archived' END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/segments",
  },
  {
    kind: "plan",
    from: sql`plans t`,
    name: sql`t.name`,
    state: sql`CASE WHEN t.archived_at IS NULL THEN 'live' ELSE 'archived' END`,
    archived: sql`t.archived_at IS NOT NULL`,
    base: "/plans",
  },
];

export const readQuery = (raw: unknown): string => (typeof raw === "string" ? raw.trim().slice(0, FIND_QUERY_MAX).trim() : "");

export const readLimit = (raw: unknown): number => (typeof raw === "number" && Number.isFinite(raw) ? Math.min(FIND_LIMIT, Math.max(1, Math.trunc(raw))) : FIND_LIMIT);

export function kindQuery(entry: KindEntry, viewer: User, query: string): SQL | null {
  const seen = entry.visible ? entry.visible(viewer) : null;
  if (seen === false) return null;
  const words = escapeLike(query);
  const conditions: SQL[] = [sql`lower(${entry.name}) LIKE lower(${`%${words}%`})`];
  if (entry.where) conditions.push(entry.where);
  if (seen) conditions.push(seen);
  return sql`(SELECT ${entry.kind}::text AS kind, t.id, ${entry.name} AS name, ${entry.state}::text AS state,
      to_char(t.updated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD') AS day, (${entry.archived}) AS archived,
      ${`${entry.base}/`} || t.id AS path, (lower(${entry.name}) LIKE lower(${`${words}%`})) AS starts, t.updated_at
    FROM ${entry.from}
    WHERE ${sql.join(conditions, sql` AND `)}
    ORDER BY 6, 8 DESC, t.updated_at DESC, t.id
    LIMIT ${FIND_LIMIT})`;
}

export function findStatement(viewer: User, query: string, limit: number): SQL {
  const parts = FIND_KINDS.map((k) => kindQuery(k, viewer, query)).filter((q): q is SQL => q !== null);
  return sql`SELECT kind, id, name, state, day, archived, path FROM (${sql.join(parts, sql` UNION ALL `)}) found
    ORDER BY archived, starts DESC, updated_at DESC, kind, id
    LIMIT ${limit}`;
}

export async function findRecords(dbx: DbOrTx, viewer: User, input: { query: unknown; limit?: unknown }): Promise<FoundRecord[]> {
  const query = readQuery(input.query);
  if (!query) return [];
  const rows = (await dbx.execute(findStatement(viewer, query, readLimit(input.limit)))) as unknown as FoundRecord[];
  return rows.map((r) => ({ kind: r.kind, id: r.id, name: r.name, state: r.state, day: r.day, archived: r.archived, path: r.path }));
}
