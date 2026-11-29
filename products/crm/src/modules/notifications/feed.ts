import { sql } from "drizzle-orm";
import { createNotificationStore } from "@codefox/shared/notifications/store";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { notifications } from "@/db/schema";
import { features } from "@/config/env";
import { enqueueJob } from "@/modules/jobs/service";
import { fanOut, preferenceStore, TOPIC_OF_KIND } from "./preferences";

/**
 * The bell's feed (migration 0220). Every notice `notifyUsers` sends is also a
 * row here for each person it names, so the bell holds it whether or not
 * their browser takes pushes: a push reaches a device that said yes, the feed
 * reaches the person. The verbs are the suite's store, as Corsac's, Pampas'
 * and Cape's feeds are; what a row says is the push's own title and body.
 */

const store = createNotificationStore({ table: notifications });

/** What a row is about, for its icon and tone in the bell; read off the record it opens when a caller names none. */
export const NOTICE_KINDS = ["lead", "deal", "task", "partner", "acquisition", "attention", "other"] as const;
export type NoticeKind = (typeof NOTICE_KINDS)[number];

const BY_PATH: Array<[RegExp, NoticeKind]> = [
  [/^\/(leads|contacts)\b/, "lead"],
  [/^\/deals\b/, "deal"],
  [/^\/tasks\b/, "task"],
  [/^\/(partner-leads|partners)\b/, "partner"],
  [/^\/acquisition\b/, "acquisition"],
  [/^\/settings\b/, "attention"],
];

export function kindOf(href: string | null | undefined): NoticeKind {
  if (!href) return "other";
  return BY_PATH.find(([path]) => path.test(href))?.[1] ?? "other";
}

export interface FeedNotice {
  title: string;
  body?: string | null;
  url?: string | null;
  tag?: string | null;
  kind?: NoticeKind;
}

/**
 * One row per person. A notice with a tag replaces that person's unread row
 * with the same tag (a proposal re-sent, a document opened again) and moves it
 * to the top, as it replaces the pop-up on their phone; read rows stay as read.
 *
 * Who is named is the caller's (the organisation's rules); what a person chose
 * for the notice's topic only narrows it (`preferences.ts`): a topic switched
 * off in their settings writes them no row, and one they asked to have emailed
 * queues one `notice.email` job, in the same transaction, unless this write only
 * replaced their unread row with the same tag (`mailable`).
 */
export async function writeFeed(dbx: DbOrTx, userIds: readonly string[], notice: FeedNotice): Promise<void> {
  if (userIds.length === 0) return;
  // A path inside Fennec only: the bell routes it with the app's router.
  const href = notice.url && /^\/(?!\/)/.test(notice.url) ? notice.url : null;
  const kind = notice.kind ?? kindOf(href);
  const topic = TOPIC_OF_KIND[kind];
  const heard = topic ? fanOut(userIds, await preferenceStore.wants(dbx, userIds, topic)) : { inbox: [...userIds], email: [] as string[] };
  const rows =
    heard.inbox.length === 0
      ? []
      : await dbx
          .insert(notifications)
          .values(
            heard.inbox.map((userId) => ({
              id: newId("ntf"),
              userId,
              kind,
              title: notice.title.slice(0, 300),
              body: notice.body ? notice.body.slice(0, 1_000) : null,
              href,
              tag: notice.tag ?? null,
            })),
          )
          .onConflictDoUpdate({
            target: [notifications.userId, notifications.tag],
            targetWhere: sql`read_at IS NULL AND tag IS NOT NULL`,
            set: {
              kind: sql`excluded.kind`,
              title: sql`excluded.title`,
              body: sql`excluded.body`,
              href: sql`excluded.href`,
              createdAt: sql`now()`,
            },
          })
          // xmax is 0 on an inserted row and set on one the conflict updated: the same statement says which.
          .returning({ userId: notifications.userId, replaced: sql<boolean>`(xmax <> 0)` });
  if (features.email()) {
    for (const userId of mailable(heard.email, rows)) {
      await enqueueJob(dbx, "notice.email", { userId, title: notice.title.slice(0, 300), body: notice.body ? notice.body.slice(0, 1_000) : null, href, topic: topic?.id ?? null });
    }
  }
}

/**
 * Who is mailed: everyone who asked for email at once, except a person whose unread row with this tag was just
 * replaced. They were mailed for it when it first arrived and have not read it, so a re-send is the same notice
 * and mails nothing; a first write, or a re-send after they read the earlier one, inserts a row and mails.
 */
export function mailable(emailUserIds: readonly string[], written: ReadonlyArray<{ userId: string; replaced: boolean }>): string[] {
  const replaced = new Set(written.filter((row) => row.replaced).map((row) => row.userId));
  return emailUserIds.filter((userId) => !replaced.has(userId));
}

/** One row as the bell reads it. */
export type FeedRow = {
  id: string;
  kind: NoticeKind;
  title: string;
  body: string | null;
  href: string | null;
  readAt: string | null;
  createdAt: string;
};

export async function feed(dbx: DbOrTx, userId: string, limit = 30, unreadOnly = false): Promise<FeedRow[]> {
  const rows = await store.list(dbx, userId, { limit, unreadOnly });
  return rows.map((r) => ({
    id: r.id,
    kind: (NOTICE_KINDS as readonly string[]).includes(r.kind ?? "") ? (r.kind as NoticeKind) : "other",
    title: r.title,
    body: r.body,
    href: r.href,
    readAt: r.readAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export const unreadCount = (dbx: DbOrTx, userId: string) => store.unreadCount(dbx, userId);
export const markRead = (dbx: DbOrTx, userId: string, ids?: string[]) => store.markRead(dbx, userId, ids);
export const clearFeed = (dbx: DbOrTx, userId: string, ids?: string[]) => store.clear(dbx, userId, ids);

/** How long a row is kept, read or not: Pampas' ninety days. */
export const FEED_RETENTION_DAYS = 90;
export const sweepFeed = (dbx: DbOrTx, now = new Date()) =>
  store.sweep(dbx, { olderThan: new Date(now.getTime() - FEED_RETENTION_DAYS * 86_400_000) });
