/**
 * Reading a page's threads (design §6.8, §7.5, §16.4). `threadsOf` is the one read for
 * anyone outside the collab service (a page's screens, WS3's review threads, WS7's `read_page` and
 * `comment`): it answers null for a page the actor cannot read, exactly as for a missing one, and hides a
 * trashed page's threads with it. An agent identity is never given a flagged comment's text, nor a flagged
 * thread's quote. A thread none of whose comments is left (all deleted) is not listed.
 *
 * A thread never reaches a share, a room, search, the graph or Ask (§8.4): nothing there reads these tables.
 */
import { and, asc, eq, getTableColumns, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { DbOrTx } from "@/lib/db/client";
import { comments, commentThreads, docState, pages, users, type AnchorKind } from "@/lib/db/schema";
import { pageAccess, type Actor } from "@/lib/write/access";
import type { LiveComment, LiveThread } from "./live";

export interface ThreadFilter {
  /** false: open threads only (the default); true: resolved only; "all": both. */
  resolved?: boolean | "all";
  kinds?: AnchorKind[];
  /** Threads on this file version only (a PDF's pages). */
  version?: number;
  /** Ids, for one thread. */
  ids?: string[];
  /** Give positions (a live client's list): only those of the page's current epoch. */
  live?: boolean;
  /** An agent identity is reading: flagged text is withheld. */
  agent?: boolean;
}

const resolver = alias(users, "resolver");

/** The page's threads as drawn, no access decided here: the caller has decided the reader may read the page. */
export async function threadViews(dbx: DbOrTx, pageId: string, filter: ThreadFilter = {}): Promise<LiveThread[]> {
  const resolved = filter.resolved ?? false;
  const rows = await dbx
    .select({ ...getTableColumns(commentThreads), creator: users.name, resolverName: resolver.name, epoch: docState.epoch })
    .from(commentThreads)
    .innerJoin(pages, and(eq(pages.organisationId, commentThreads.organisationId), eq(pages.id, commentThreads.pageId)))
    .innerJoin(users, and(eq(users.organisationId, commentThreads.organisationId), eq(users.id, commentThreads.createdBy)))
    .leftJoin(resolver, and(eq(resolver.organisationId, commentThreads.organisationId), eq(resolver.id, commentThreads.resolvedBy)))
    .leftJoin(docState, eq(docState.pageId, commentThreads.pageId))
    .where(
      and(
        eq(commentThreads.pageId, pageId),
        isNull(pages.trashedAt),
        resolved === "all" ? undefined : resolved ? isNotNull(commentThreads.resolvedAt) : isNull(commentThreads.resolvedAt),
        filter.kinds ? inArray(commentThreads.anchorKind, filter.kinds) : undefined,
        filter.version !== undefined ? eq(commentThreads.version, filter.version) : undefined,
        filter.ids ? inArray(commentThreads.id, filter.ids) : undefined,
      ),
    )
    .orderBy(asc(commentThreads.createdAt), asc(commentThreads.id));
  if (rows.length === 0) return [];
  const said = await dbx
    .select({ ...getTableColumns(comments), author: users.name })
    .from(comments)
    .innerJoin(users, and(eq(users.organisationId, comments.organisationId), eq(users.id, comments.authorId)))
    .where(inArray(comments.threadId, rows.map((r) => r.id)))
    .orderBy(asc(comments.createdAt), asc(comments.id));
  const byThread = new Map<string, LiveComment[]>();
  for (const c of said) {
    const withheld = filter.agent && c.credentialFlagged;
    const list = byThread.get(c.threadId) ?? [];
    list.push({
      id: c.id,
      author: { id: c.authorId, name: c.author },
      body: withheld ? "" : c.body,
      createdAt: c.createdAt.toISOString(),
      editedAt: c.editedAt?.toISOString() ?? null,
      deleted: c.deletedAt !== null,
      flagged: c.credentialFlagged,
    });
    byThread.set(c.threadId, list);
  }
  return rows
    .filter((r) => (byThread.get(r.id) ?? []).some((c) => !c.deleted))
    .map(({ creator, resolverName, epoch, ...t }) => {
      const withheld = filter.agent && t.credentialFlagged;
      return {
        id: t.id,
        kind: t.anchorKind,
        quote: withheld ? null : t.quote,
        before: withheld ? "" : t.quoteBefore,
        after: withheld ? "" : t.quoteAfter,
        pdfPage: t.pdfPage,
        positions: filter.live && t.anchorStart && t.anchorEnd && t.anchorEpoch === (epoch ?? 0) ? { start: t.anchorStart, end: t.anchorEnd } : null,
        state: t.state,
        version: t.version,
        anchoredVersion: t.anchoredVersion,
        createdBy: { id: t.createdBy, name: creator },
        createdAt: t.createdAt.toISOString(),
        resolved: t.resolvedAt ? { by: resolverName ?? "", at: t.resolvedAt.toISOString() } : null,
        comments: byThread.get(t.id) ?? [],
      };
    });
}

/**
 * A page's threads for `actor`, or null when they cannot read the page (missing, trashed, unreadable and in
 * another organisation are one answer). For WS3's review threads and WS7's tools as much as for the screens.
 */
export async function threadsOf(dbx: DbOrTx, input: { organisationId: string; actor: Actor; pageId: string }, filter: Omit<ThreadFilter, "agent" | "live"> = {}): Promise<LiveThread[] | null> {
  if (!(await pageAccess(dbx, input))) return null;
  return threadViews(dbx, input.pageId, { ...filter, agent: input.actor.kind === "agent" });
}

/** How many open threads a page holds: what `LIBRARY_THREADS_PER_PAGE` bounds. */
export async function openThreadCount(dbx: DbOrTx, pageId: string): Promise<number> {
  const [row] = await dbx.select({ n: sql<number>`count(*)::int` }).from(commentThreads).where(and(eq(commentThreads.pageId, pageId), isNull(commentThreads.resolvedAt)));
  return row?.n ?? 0;
}
