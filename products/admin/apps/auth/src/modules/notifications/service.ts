import { createNotificationStore } from "@codefox/shared/notifications/store.ts";
import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";
import { newId } from "@/common/ids";
import type { DbOrTx } from "@/db/client";
import { appGrants, identities, notifications, notificationWatch, orgs } from "@/db/schema";
import { preferenceStore, TOPIC, type TopicId } from "./topics";

/**
 * The console's bell (migration 0043): who is told, what is written, and the feed verbs the routes call.
 *
 * **Who is told.** People who can use this console: an active person in an active org holding a live `management`
 * grant (owner or member; a member reads everything here, so they are told what they can see). Never an agent
 * (`identities.kind = 'agent'` never signs in and has no bell), never an ordinary member of the workspace who only
 * holds product grants. The person whose own act it was is left out (`except`): they already know.
 *
 * **What is written.** One snapshot row per reader who left the topic on (`wants`, one query), with a plain sentence
 * and the console page it opens. Ids, names and labels only: never a token, a key, a secret or a URL somebody else
 * typed. A notice never throws into the act that raised it (`notifySafely`): a sign-in or a delivery must not fail
 * because the bell could not be written.
 */

/** The suite's notification store over Admin's table. */
export const store = createNotificationStore({ table: notifications });

export type NotificationRow = typeof notifications.$inferSelect;

/** How long a row stays in the bell. Swept hourly by the router's purge. */
export const RETENTION_DAYS = 30;

export interface Notice {
  topic: TopicId;
  kind: string;
  title: string;
  body?: string | null;
  /** A console path. */
  href?: string | null;
  actorName?: string | null;
  /** Identities who are not told (the actor). */
  except?: readonly (string | null | undefined)[];
}

/** Everyone who can use this console now: live `management` grant, active person, active org. */
export async function consoleStaff(dbx: DbOrTx): Promise<string[]> {
  const rows = await dbx
    .select({ id: identities.id })
    .from(appGrants)
    .innerJoin(identities, eq(identities.id, appGrants.identityId))
    .innerJoin(orgs, eq(orgs.id, identities.orgId))
    .where(
      and(
        eq(appGrants.app, "management"),
        isNull(appGrants.revokedAt),
        eq(identities.kind, "person"),
        eq(identities.status, "active"),
        eq(orgs.status, "active"),
      ),
    );
  return [...new Set(rows.map((r) => r.id))];
}

/** Of these people, those who keep `topic` in their bell. */
export async function inboxFor(dbx: DbOrTx, people: readonly string[], topic: TopicId): Promise<string[]> {
  if (people.length === 0) return [];
  const wants = await preferenceStore.wants(dbx, people, TOPIC[topic]);
  return people.filter((id) => wants.get(id)?.inbox !== false);
}

/** Writes the notice to every console user who wants it. Returns how many rows were written. */
export async function notify(dbx: DbOrTx, notice: Notice): Promise<number> {
  const except = new Set(notice.except?.filter(Boolean));
  const staff = (await consoleStaff(dbx)).filter((id) => !except.has(id));
  const readers = await inboxFor(dbx, staff, notice.topic);
  if (readers.length === 0) return 0;
  const rows = await store.write(
    dbx,
    readers.map((userId) => ({
      id: newId("ntf"),
      userId,
      topic: notice.topic,
      kind: notice.kind,
      title: notice.title,
      body: notice.body ?? null,
      href: notice.href ?? null,
      actorName: notice.actorName ?? null,
    })),
  );
  return rows.length;
}

/** {@link notify} for a call site whose own work must not fail on it: a failure is a log line. */
export async function notifySafely(dbx: DbOrTx, notice: Notice): Promise<void> {
  try {
    await notify(dbx, notice);
  } catch (error) {
    console.warn(`[notifications] ${notice.kind} not written: ${String(error).slice(0, 200)}`);
  }
}

/**
 * Records that `key` is now in `state`, and answers what it was before: `undefined` when it was already in this
 * state (nothing changed), `null` when it had never been seen, else the previous state. One statement, so two
 * processes looking at once cannot both see the change: the conflict update's `WHERE` is re-checked against the row
 * as the other one left it, so the second one writes nothing and gets no row back.
 *
 * `before` is a plain read of the statement's snapshot. It must not lock (`FOR UPDATE`): the CTE is only read by
 * `RETURNING`, after this same statement updated the row, and Postgres skips a row the current command modified when
 * it locks, so every change read as "never seen" and the bell was never told (build 206).
 */
export async function transition(dbx: DbOrTx, key: string, state: string): Promise<string | null | undefined> {
  const rows = (await dbx.execute(sql`
    WITH before AS (SELECT state FROM notification_watch WHERE key = ${key})
    INSERT INTO notification_watch (key, state, changed_at) VALUES (${key}, ${state}, now())
    ON CONFLICT (key) DO UPDATE SET state = excluded.state, changed_at = now()
      WHERE notification_watch.state IS DISTINCT FROM excluded.state
    RETURNING (SELECT state FROM before) AS previous
  `)) as unknown as Array<{ previous: string | null }>;
  const row = rows[0];
  return row ? row.previous : undefined;
}

/** Moves `key` back to `state` only if it is somewhere else now: the cheap "it is fine again" on a hot path. */
export async function settle(dbx: DbOrTx, key: string, state: string): Promise<void> {
  await dbx
    .update(notificationWatch)
    .set({ state, changedAt: new Date() })
    .where(and(eq(notificationWatch.key, key), ne(notificationWatch.state, state)));
}

/** The calm state every watched key returns to. */
export const WATCH_OK = "ok";

const FEED_LIMIT = 20;

/** One person's feed, newest first. */
export function listNotifications(dbx: DbOrTx, identityId: string, limit = FEED_LIMIT): Promise<NotificationRow[]> {
  return store.list(dbx, identityId, { limit });
}

export function unreadCount(dbx: DbOrTx, identityId: string): Promise<number> {
  return store.unreadCount(dbx, identityId);
}

/** Scoped to `identityId`: another person's ids are a no-op. */
export function markRead(dbx: DbOrTx, identityId: string, ids?: string[]): Promise<number> {
  return store.markRead(dbx, identityId, ids);
}

/** Scoped to `identityId`: another person's ids are a no-op. */
export function clearNotifications(dbx: DbOrTx, identityId: string, ids?: string[]): Promise<number> {
  return store.clear(dbx, identityId, ids);
}

/** Drops rows past {@link RETENTION_DAYS}, and watch rows nobody has looked at in as long. */
export async function sweepNotifications(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const olderThan = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
  const removed = await store.sweep(dbx, { olderThan });
  // A watch key for a subscription that was deleted, or a product that left the suite, has no reason to stay; a
  // live one is refreshed whenever its state changes, and dropping a calm one only means its next problem is told.
  await dbx.delete(notificationWatch).where(and(lt(notificationWatch.changedAt, olderThan), eq(notificationWatch.state, WATCH_OK)));
  return removed;
}
