/**
 * A new version first makes its authors watch the page, then tells everyone else who watches it in one
 * notice per page until they read it, counted, never one per version. Channels `import`, `sync` and
 * `rename` never notify.
 * A new thread is one entry, but not to a watcher its comments mention, who is already told. Never the
 * people who wrote it, an agent, or a watcher who cannot read the page.
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { commentMentions, comments, pages, users } from "@/lib/db/schema";
import { enqueueDelivery, type DeliveryContext } from "@/lib/outbox/jobs";
import { reviewThreadHref } from "@/lib/proposals/thread-links";
import { watchWhatTheyWrote } from "@/lib/watches/auto";
import { watchersOf } from "@/lib/watches/read";
import { notify } from "../notify";
import { watchChangedTitle, watchThreadTitle, writerWords } from "../words";

/** The channels whose versions are news to a page's watchers. */
const NOTICE_CHANNELS = ["editor", "mcp", "proposal", "restore", "render"] as const;

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function fanOut(payload: Record<string, unknown>, ctx: DeliveryContext): Promise<void> {
  if (typeof payload.threadId === "string") return thread(ctx.db, payload);
  return changed(ctx.db, payload);
}

async function pageOf(db: DbOrTx, organisationId: string, pageId: string) {
  const [page] = await db
    .select({ title: pages.title, trashedAt: pages.trashedAt })
    .from(pages)
    .where(and(eq(pages.organisationId, organisationId), eq(pages.id, pageId)));
  return page && !page.trashedAt ? page : null;
}

async function changed(db: DbOrTx, p: Record<string, unknown>): Promise<void> {
  const organisationId = str(p.organisationId);
  const pageId = str(p.pageId);
  const channel = str(p.channel);
  const version = Number(p.version);
  const authorIds = Array.isArray(p.authorIds) ? p.authorIds.filter((a): a is string => typeof a === "string") : [];
  await watchWhatTheyWrote(db, { organisationId, pageId, authorIds, channel });
  if (!(NOTICE_CHANNELS as readonly string[]).includes(channel) || !Number.isInteger(version)) return;
  const page = await pageOf(db, organisationId, pageId);
  if (!page) return;
  const watchers = (await watchersOf(db, organisationId, pageId)).filter((w) => !authorIds.includes(w));
  if (!watchers.length) return;

  const viaAi = channel === "mcp" || !!p.mcpSessionId;
  const people = authorIds.length ? await db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(and(eq(users.organisationId, organisationId), inArray(users.id, authorIds))) : [];
  const writers = authorIds.map((id) => people.find((u) => u.id === id)).filter((u) => !!u).map((u) => writerWords(u!.name, viaAi && u!.kind === "person"));
  const face = authorIds.map((id) => people.find((u) => u.id === id)?.name).find((n) => !!n) ?? null;

  const title = watchChangedTitle(writers.length ? writers : ["Someone"], page.title, version === 1);
  await notify(
    db,
    watchers.map((userId) => ({ organisationId, userId, kind: "watch.changed", title, href: `/p/${pageId}`, actorName: face, pageId, groupKey: `watch.changed:${pageId}` })),
  );
}

/** In the transaction that starts a thread. One entry per thread, never for its later replies. */
export async function tellWatchersOfThread(tx: DbOrTx, t: { organisationId: string; pageId: string; threadId: string; authorId: string }): Promise<void> {
  await enqueueDelivery(tx, "library.deliver.notice.watch", { ...t }, { idempotencyKey: `watch.thread:${t.threadId}` });
}

async function thread(db: DbOrTx, p: Record<string, unknown>): Promise<void> {
  const organisationId = str(p.organisationId);
  const pageId = str(p.pageId);
  const threadId = str(p.threadId);
  const authorId = str(p.authorId);
  const page = await pageOf(db, organisationId, pageId);
  if (!page) return;
  const [author] = await db.select({ name: users.name }).from(users).where(and(eq(users.organisationId, organisationId), eq(users.id, authorId)));
  const name = author?.name ?? "Someone";
  // A review thread opens on its suggestion's review (lib/proposals/thread-links.ts).
  const href = (await reviewThreadHref(db, organisationId, threadId)) ?? `/p/${pageId}#thread-${threadId}`;
  // Someone the thread mentions hears of it once, by the mention (./mention.ts), never twice for one comment.
  const mentioned = await db
    .select({ userId: commentMentions.userId })
    .from(commentMentions)
    .innerJoin(comments, and(eq(comments.organisationId, commentMentions.organisationId), eq(comments.id, commentMentions.commentId)))
    .where(and(eq(commentMentions.organisationId, organisationId), eq(comments.threadId, threadId), eq(commentMentions.outcome, "told")));
  const told = new Set(mentioned.map((m) => m.userId));
  await notify(
    db,
    (await watchersOf(db, organisationId, pageId)).filter((userId) => !told.has(userId)).map((userId) => ({
      organisationId,
      userId,
      kind: "watch.thread",
      title: watchThreadTitle(name, page.title),
      href,
      actorId: authorId,
      actorName: name,
      pageId,
    })),
  );
}
