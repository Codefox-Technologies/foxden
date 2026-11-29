/**
 * A change, or a new thread, on what someone watches, told once per page per digest period (design §9):
 * the delivery lane hands this the write path's `library.version.created` event
 * (and `library.deliver.notice.watch`, for a new thread, `tellWatchersOfThread`), and this tells each watcher
 * through `notify()` (lib/notifications/notify.ts), which keeps §7.5 and each person's choices.
 *
 * - **A new version** first makes its authors watch the page (lib/watches/auto.ts), then tells everyone else
 *   who watches it (lib/watches/read.ts) in ONE entry per page per digest period, rewritten in place with
 *   who and how many ("Cal and Claude for Bea changed Q4 pricing plan, 3 versions"), never one per version.
 *   Its tally keeps the version numbers it counted, so a retried event counts nothing twice.
 * - **Imports and mirror runs never notify** (channel `import`, `sync`), nor a rename's rewrite of the links
 *   in other pages (`rename`): none is news about the page.
 * - **A new thread** (WS2's comments) is one entry per thread, to the page's watchers, in the digest by
 *   default (question 7), but not to a watcher its comments mention: "mentioned you" already told them of it.
 * - Never the people who wrote it, never an agent, never a watcher who cannot read the page (notify()).
 */
import { and, eq, inArray } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db/client";
import { commentMentions, comments, notifications, pages, spaces, users, versions } from "@/lib/db/schema";
import { enqueueDelivery, type DeliveryContext } from "@/lib/outbox/jobs";
import { reviewThreadHref } from "@/lib/proposals/thread-links";
import { watchWhatTheyWrote } from "@/lib/watches/auto";
import { watchersOf } from "@/lib/watches/read";
import { noticeSettingsOf } from "../choices";
import { digestPeriod } from "../digest";
import { notify } from "../notify";
import { watchChangedTitle, watchThreadTitle, writerWords } from "../words";

/** The channels whose versions are news to a page's watchers. */
export const NOTICE_CHANNELS = ["editor", "mcp", "proposal", "restore", "render"] as const;

/** The most version numbers a tally keeps; past it, the count still grows. */
const TALLY_VERSIONS = 500;

export interface WatchTally {
  /** The version numbers counted this period. */
  versions: number[];
  /** Who wrote them, as watchers read it, first first. */
  writers: string[];
  /** Whether the first was the page's first version (the page was added). */
  added: boolean;
}

const str = (v: unknown) => (typeof v === "string" ? v : "");

export async function fanOut(payload: Record<string, unknown>, ctx: DeliveryContext): Promise<void> {
  if (typeof payload.threadId === "string") return thread(ctx.db, payload);
  return changed(ctx.db, payload);
}

/** Merges one version into a period's tally; answers null when it is already counted. */
export function addToTally(before: WatchTally | null, version: number, writers: readonly string[]): WatchTally | null {
  if (before?.versions.includes(version)) return null;
  const versions = [...(before?.versions ?? []), version].sort((a, b) => a - b).slice(-TALLY_VERSIONS);
  const named = [...(before?.writers ?? [])];
  for (const w of writers) if (!named.includes(w)) named.push(w);
  return { versions, writers: named.slice(0, 20), added: (before?.added ?? false) || version === 1 };
}

async function pageOf(db: DbOrTx, organisationId: string, pageId: string) {
  const [page] = await db
    .select({ title: pages.title, trashedAt: pages.trashedAt, space: spaces.name })
    .from(pages)
    .innerJoin(spaces, eq(spaces.id, pages.spaceId))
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

  const [made] = await db.select({ at: versions.createdAt }).from(versions).where(and(eq(versions.id, str(p.versionId)), eq(versions.pageId, pageId)));
  const at = made?.at ?? new Date();
  const viaAi = channel === "mcp" || !!p.mcpSessionId;
  const people = authorIds.length ? await db.select({ id: users.id, name: users.name, kind: users.kind }).from(users).where(and(eq(users.organisationId, organisationId), inArray(users.id, authorIds))) : [];
  const writers = authorIds.map((id) => people.find((u) => u.id === id)).filter((u) => !!u).map((u) => writerWords(u!.name, viaAi && u!.kind === "person"));
  const face = authorIds.map((id) => people.find((u) => u.id === id)?.name).find((n) => !!n) ?? null;

  for (const userId of watchers) {
    const period = digestPeriod(at, await noticeSettingsOf(db, { id: userId, organisationId }));
    const dedupeKey = `watch.changed:${pageId}:${period}`;
    const [entry] = await db.select({ detail: notifications.detail }).from(notifications).where(and(eq(notifications.organisationId, organisationId), eq(notifications.userId, userId), eq(notifications.dedupeKey, dedupeKey)));
    const tally = addToTally((entry?.detail as WatchTally | null | undefined) ?? null, version, writers.length ? writers : ["Someone"]);
    if (!tally) continue;
    await notify(db, [
      {
        organisationId,
        userId,
        kind: "watch.changed",
        title: watchChangedTitle(tally.writers, page.title, tally.versions.length, tally.added),
        href: `/p/${pageId}`,
        actorName: face,
        context: page.space,
        pageId,
        dedupeKey,
        rewrite: true,
        detail: { ...tally },
        at,
      },
    ]);
  }
}

/**
 * WS2's call, in the transaction that starts a thread: its page's watchers hear of it (`watch.thread`),
 * through this lane. One entry per thread, never for its later replies (those are `comment.reply`).
 */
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
  // A review thread opens on its suggestion's review (WS3, lib/proposals/thread-links.ts).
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
      context: page.space,
      pageId,
      subject: threadId,
      dedupeKey: `watch.thread:${threadId}`,
    })),
  );
}
