import { createInbox, type NoticeTone } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import { and, eq, isNull, lt, ne, sql } from "drizzle-orm";
import type { DbOrTx } from "@/db/client";
import { appGrants, identities, notificationWatch, orgs } from "@/db/schema";
import { NOTIFICATION_MAIL, TOPICS, type TopicId } from "./topics";

/**
 * **Who is told**: an active person in an active org holding a live `management` grant. Never an agent, never
 * somebody with only product grants, and not the person whose own act it was (`except`).
 * **What is written**: a plain sentence and the console page it opens. Ids, names and labels only: never a
 * token, a key, a secret or a URL somebody else typed. A notice never fails the act that raised it
 * (`notifySafely`).
 */

export const inbox = createInbox({ topics: TOPICS, mail: NOTIFICATION_MAIL });

export const conn = (dbx: DbOrTx) => drizzleRunner(dbx as never);

export const RETENTION_DAYS = 30;

export interface Notice {
  topic: TopicId;
  /** For the log line when a notice cannot be written. */
  kind: string;
  title: string;
  body?: string | null;
  href?: string | null;
  actorName?: string | null;
  /** The actor: they already know. */
  except?: readonly (string | null | undefined)[];
}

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

const TONE: Record<TopicId, NoticeTone> = { access: "accent", health: "warning", ai: "warning", security: "neutral", delivery: "danger", waiting: "warning", schedule: "warning" };

export async function notify(dbx: DbOrTx, notice: Notice): Promise<number> {
  const except = new Set(notice.except?.filter(Boolean));
  const staff = (await consoleStaff(dbx)).filter((id) => !except.has(id));
  const written = await inbox.notify(conn(dbx), {
    to: staff,
    topic: notice.topic,
    tone: TONE[notice.topic],
    title: notice.title,
    body: notice.body,
    href: notice.href,
    actorName: notice.actorName,
  });
  return written.length;
}

/** For a call site whose own work must not fail on it: a failure is a log line. */
export async function notifySafely(dbx: DbOrTx, notice: Notice): Promise<void> {
  try {
    await notify(dbx, notice);
  } catch (error) {
    console.warn(`[notifications] ${notice.kind} not written: ${String(error).slice(0, 200)}`);
  }
}

/**
 * `undefined`: already in this state. `null`: never seen before. Else the previous state. One statement, so
 * two processes looking at once cannot both see the change: the update's `WHERE` is checked again against the
 * row the other one left.
 * `before` must not lock (`FOR UPDATE`): the CTE is read by `RETURNING`, after this statement updated the row,
 * and Postgres skips such a row when it locks, so every change would read as "never seen".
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

export async function settle(dbx: DbOrTx, key: string, state: string): Promise<void> {
  await dbx
    .update(notificationWatch)
    .set({ state, changedAt: new Date() })
    .where(and(eq(notificationWatch.key, key), ne(notificationWatch.state, state)));
}

export const WATCH_OK = "ok";

export async function sweepNotifications(dbx: DbOrTx, now: Date = new Date()): Promise<number> {
  const olderThan = new Date(now.getTime() - RETENTION_DAYS * 86_400_000);
  const removed = await inbox.sweep(conn(dbx), olderThan);
  // Dropping a calm row only means its next problem is told.
  await dbx.delete(notificationWatch).where(and(lt(notificationWatch.changedAt, olderThan), eq(notificationWatch.state, WATCH_OK)));
  return removed;
}
