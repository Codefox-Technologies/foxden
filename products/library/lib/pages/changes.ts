import { and, count, desc, eq, gte, isNull, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { pages, spaces, users, versions } from "@/lib/db/schema";
import { activeSpace, type Viewer } from "@/lib/spaces/access";
import { changedBy, type ChangedPage } from "./queries";

/**
 * What changed, in full (owner: Home's "See all" opened the graph, which lists nothing): every page the
 * viewer can read whose newest version is from the chosen period, newest first, a page at a time, with who wrote it
 * and whether that was an AI. It is Home's own list (`changedPages`, lib/pages/queries.ts) carried on, so the two
 * never disagree: the same newest-version read, joined through `activeSpace`, so a page in a space the viewer cannot
 * read is never listed, counted, or named in the spaces it offers to narrow to; nor is a page in the trash, or one in
 * an archived space (0094), which is read by its address and out of every list.
 */

/** The periods the list offers, in days. */
export const CHANGE_PERIODS = { week: 7, month: 30, quarter: 90 } as const;
export type ChangePeriod = keyof typeof CHANGE_PERIODS;

/** Who wrote the newest version: a person, or an AI (an MCP write). */
export const CHANGE_AUTHORS = ["people", "ai"] as const;
export type ChangeAuthor = (typeof CHANGE_AUTHORS)[number];

/** How many one page of the list shows. */
export const CHANGES_PAGE = 50;

export interface ChangeRow extends ChangedPage {
  spaceSlug: string;
}

export interface Changes {
  rows: ChangeRow[];
  /** How many match the filters in all, of which `rows` is the first `limit`. */
  total: number;
  /** The spaces that hold a change in the period (whoever wrote it), most first: what the list narrows to. */
  spaces: Array<{ slug: string; name: string; changed: number }>;
}

export async function listChanges(
  db: DbOrTx,
  viewer: Viewer,
  opts: { period?: ChangePeriod; /** A space's slug; one the viewer cannot read narrows to nothing. */ space?: string; by?: ChangeAuthor; limit?: number; now?: Date } = {},
): Promise<Changes> {
  const since = new Date((opts.now ?? new Date()).getTime() - CHANGE_PERIODS[opts.period ?? "week"] * 86_400_000);
  const limit = Math.max(1, Math.min(opts.limit ?? CHANGES_PAGE, 500));
  const newest = db
    .selectDistinctOn([versions.pageId], { pageId: versions.pageId, number: versions.number, at: versions.createdAt, channel: versions.channel, author: sql<string | null>`${versions.authorIds}[1]`.as("author"), importedAuthor: versions.importedAuthor })
    .from(versions)
    .where(and(eq(versions.organisationId, viewer.organisationId), gte(versions.createdAt, since)))
    .orderBy(versions.pageId, desc(versions.number))
    .as("newest");
  const readable = and(isNull(pages.trashedAt), activeSpace(viewer));
  const wrote = opts.by === "ai" ? eq(newest.channel, "mcp") : opts.by === "people" ? ne(newest.channel, "mcp") : undefined;
  const matching = and(readable, wrote, opts.space ? eq(spaces.slug, opts.space) : undefined);
  const [rows, [counted], inSpaces] = await Promise.all([
    db
      .select({ id: pages.id, title: pages.title, spaceName: spaces.name, spaceSlug: spaces.slug, at: newest.at, channel: newest.channel, number: newest.number, by: users.name, importedAuthor: newest.importedAuthor })
      .from(newest)
      .innerJoin(pages, eq(newest.pageId, pages.id))
      .innerJoin(spaces, eq(pages.spaceId, spaces.id))
      .leftJoin(users, eq(users.id, newest.author))
      .where(matching)
      .orderBy(desc(newest.at), pages.id)
      .limit(limit),
    db.select({ n: count() }).from(newest).innerJoin(pages, eq(newest.pageId, pages.id)).innerJoin(spaces, eq(pages.spaceId, spaces.id)).where(matching),
    db
      .select({ slug: spaces.slug, name: spaces.name, changed: count() })
      .from(newest)
      .innerJoin(pages, eq(newest.pageId, pages.id))
      .innerJoin(spaces, eq(pages.spaceId, spaces.id))
      .where(readable)
      .groupBy(spaces.id, spaces.slug, spaces.name)
      .orderBy(desc(count()), spaces.name),
  ]);
  return {
    rows: rows.map((r) => ({ id: r.id, title: r.title, spaceName: r.spaceName, spaceSlug: r.spaceSlug, at: r.at, by: changedBy(r.by, r.importedAuthor), ai: r.channel === "mcp", isNew: r.number === 1 })),
    total: counted?.n ?? 0,
    spaces: inSpaces,
  };
}
