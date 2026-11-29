import { createNotificationStore } from "@codefox/shared/notifications/store.ts";
import { and, eq, lt, sql } from "drizzle-orm";
import { db } from "@/lib/db/client";
import { notifications, type NotificationKind } from "@/lib/db/schema/notifications";

/**
 * The bell's reader (CC-31): one person's own rows, through the suite's notification store. Rows are written by
 * `notify.ts`; a row older than 30 days is pruned on its person's next read. Every verb is scoped to the session's
 * person, so another person's ids match nothing.
 */
const store = createNotificationStore({ table: notifications });
const FEED_LIMIT = 50;
const KEEP_DAYS = 30;

export type FeedRow = { id: string; kind: NotificationKind; subject: string; count: number; actorName: string | null; title: string | null; detail: string | null;
  tone: "urgent" | "warning" | "info" | null; interactionId: string | null; readAt: string | null; createdAt: string };

export async function feed(userId: string): Promise<{ unread: number; data: FeedRow[] }> {
  await db.delete(notifications).where(and(eq(notifications.userId, userId), lt(notifications.createdAt, sql`clock_timestamp() - ${`${KEEP_DAYS} days`}::interval`)));
  const [rows, unread] = await Promise.all([store.list(db, userId, { limit: FEED_LIMIT }), store.unreadCount(db, userId)]);
  return { unread, data: rows.map(r => ({ id: r.id, kind: r.kind, subject: r.subject, count: r.count, actorName: r.actorName, title: r.title, detail: r.detail, tone: r.tone,
    interactionId: r.interactionId, readAt: r.readAt?.toISOString() ?? null, createdAt: r.createdAt.toISOString() })) };
}

export const markRead = (userId: string, ids?: string[]) => store.markRead(db, userId, ids);
export const clearFeed = (userId: string, ids?: string[]) => store.clear(db, userId, ids);
