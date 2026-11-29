import "server-only";
import { randomBytes } from "node:crypto";
import type { EmailPreferences, PreferencesChange } from "@codefox/shared/notifications/email.ts";
import { createSqlNotificationStore, createSqlPreferenceStore } from "@codefox/shared/notifications/sql.ts";
import type { TopicSpec } from "@codefox/shared/notifications/core.ts";
import { getDb } from "./db";
import type { Meeting, MeetingStatus } from "./types";

/**
 * The bell's feed (schema.pg.sql `notifications`, `notification_preferences`),
 * over the suite's raw-SQL notification store: Arctic has no Drizzle, so it
 * takes the postgres.js adapter (`@codefox/shared/notifications/sql`), with the
 * same verbs and the same wire as every other product's bell.
 *
 * Four kinds, in three topics, each written server-side where it happens:
 *
 *  - `bot_failed` / `bot_waiting`: the notetaker could not join one of your
 *    meetings, or is waiting in a lobby only a person can open. Written by
 *    `applyStatus` (lib/webhook-handlers.ts) on the status moving there, which
 *    is where the bot's own report and the reaper's registry check both land,
 *    and by the calendar sweep's missed join window (lib/sync.ts).
 *  - `meeting_shared`: somebody shared a meeting with you by address. Written
 *    beside the share email (PATCH /api/meetings/[id], MCP update_meeting).
 *  - `notes_ready`: the first notes for a meeting you own are written
 *    (lib/enhance-queue.ts, the moment that also announces the meeting ended).
 *
 * Arctic offers no email choice here (`mail: false`): the share email is the
 * share's own, sent as before to every new address, and nothing else is mailed.
 * Who and what (product owner, "be careful of what we send people
 * outside of the org"): a row is written only for an active, signed-in member
 * of this workspace, resolved by id; a guest or any address that is not a
 * member gets no row and no mail. A row holds ids, the meeting's title and,
 * for a share, the sharer's display name, and is read in fixed sentences
 * (components/ArcticBell.tsx): never transcript text, a summary, an
 * email address, a bot or provider error, or a meeting link.
 *
 * A write never throws: the bell must not cost a webhook, a share or the notes.
 */

const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

export const TOPICS = {
  bot: { id: "bot", label: "The notetaker", hint: "It could not join one of your meetings, or is waiting in the lobby for you to let it in.", offers, defaults },
  shared: { id: "shared", label: "Shared with you", hint: "Someone shares a meeting with you.", offers, defaults },
  notes: { id: "notes", label: "Notes ready", hint: "The notes for a meeting you own are written.", offers, defaults },
} satisfies Record<string, TopicSpec>;

/** In the order the settings draw them. */
const TOPIC_LIST: readonly TopicSpec[] = [TOPICS.bot, TOPICS.shared, TOPICS.notes];

export type NotificationKind = "bot_failed" | "bot_waiting" | "meeting_shared" | "notes_ready";

const TOPIC_OF: Record<NotificationKind, TopicSpec> = {
  bot_failed: TOPICS.bot,
  bot_waiting: TOPICS.bot,
  meeting_shared: TOPICS.shared,
  notes_ready: TOPICS.notes,
};

const feed = createSqlNotificationStore<StoredRow>({ table: "notifications" });
const preferences = createSqlPreferenceStore({ table: "notification_preferences" });

interface StoredRow {
  id: string;
  user_id: string;
  kind: NotificationKind;
  meeting_id: string | null;
  meeting_title: string | null;
  actor_name: string | null;
  read_at: Date | null;
  created_at: Date;
}

/** One feed row on the wire, as the bell reads it (`components/ArcticBell.tsx`). */
export interface FeedRow {
  id: string;
  kind: NotificationKind;
  meetingId: string | null;
  meetingTitle: string | null;
  actorName: string | null;
  readAt: string | null;
  createdAt: string;
}

export interface Notice {
  userId: string;
  kind: NotificationKind;
  meetingId: string;
  meetingTitle?: string | null;
  actorName?: string | null;
}

const FEED_LIMIT = 30;
const KEEP_DAYS = 30;

/**
 * Writes these notices, each to its person unless they turned its topic off.
 * Never throws: logged, and the caller carries on.
 */
export async function notify(notices: readonly Notice[]): Promise<void> {
  if (notices.length === 0) return;
  try {
    const db = getDb();
    if (!db) return;
    // Only a signed-in member of this workspace has a bell: an id that is not an
    // active person here (a guest, an agent, a no-sign-in install's "system")
    // gets nothing.
    const ids = [...new Set(notices.map((n) => n.userId))];
    const members = new Set(
      (await db<{ id: string }[]>`select id from users where id = any(${ids}) and deactivated_at is null and kind = 'person'`).map((u) => u.id),
    );
    const rows: Array<Record<string, unknown>> = [];
    for (const topic of new Set(notices.map((n) => TOPIC_OF[n.kind]))) {
      const mine = notices.filter((n) => TOPIC_OF[n.kind] === topic && members.has(n.userId));
      if (mine.length === 0) continue;
      const wants = await preferences.wants(db, [...new Set(mine.map((n) => n.userId))], topic);
      for (const n of mine) {
        if (!wants.get(n.userId)?.inbox) continue;
        rows.push({
          id: `ntf_${randomBytes(8).toString("hex")}`,
          user_id: n.userId,
          kind: n.kind,
          meeting_id: n.meetingId,
          meeting_title: n.meetingTitle?.trim() || null,
          actor_name: n.actorName?.trim() || null,
        });
      }
    }
    await feed.write(db, rows);
  } catch (err) {
    // Kinds only: never a title, a name or a reason in the log.
    console.error(`[notifications] write failed (${notices.map((n) => n.kind).join(",")}): ${err instanceof Error ? err.message : err}`);
  }
}

const ALERTING: Partial<Record<MeetingStatus, NotificationKind>> = { failed: "bot_failed", waiting_admission: "bot_waiting" };

/**
 * The notetaker's news for the meeting's owner, when a status write moved the
 * meeting into `failed` or `waiting_admission`. A status that was already
 * there (the bot's outbox redelivers) is not news; nor is a meeting with no
 * owner to tell.
 */
export function botNotice(before: Pick<Meeting, "status">, after: Meeting): Notice | null {
  const kind = ALERTING[after.status];
  if (!kind || before.status === after.status || !after.createdBy) return null;
  return {
    userId: after.createdBy,
    kind,
    meetingId: after.id,
    meetingTitle: after.title,
  };
}

/** `botNotice`, written. */
export async function notifyBotStatus(before: Pick<Meeting, "status">, after: Meeting): Promise<void> {
  const notice = botNotice(before, after);
  if (notice) await notify([notice]);
}

/**
 * Newly shared addresses that are people in the meeting's workspace get a feed
 * row (an address with no account here has only the email). Never the sharer.
 */
export async function notifyShared(meeting: Meeting, addresses: readonly string[], sharer: { userId: string; orgId: string }): Promise<void> {
  if (addresses.length === 0) return;
  try {
    const db = getDb();
    if (!db) return;
    const lower = [...new Set(addresses.map((a) => a.toLowerCase()))];
    const people = await db<{ id: string }[]>`
      select id from users
       where lower(email) = any(${lower}) and org_id = ${meeting.orgId ?? sharer.orgId}
         and deactivated_at is null and kind = 'person' and id <> ${sharer.userId}`;
    if (people.length === 0) return;
    const [me] = await db<{ name: string | null; email: string }[]>`select name, email from users where id = ${sharer.userId}`;
    const actorName = me ? me.name || me.email : null;
    await notify(people.map((p) => ({ userId: p.id, kind: "meeting_shared" as const, meetingId: meeting.id, meetingTitle: meeting.title, actorName })));
  } catch (err) {
    console.error(`[notifications] share notice failed for meeting=${meeting.id}: ${err instanceof Error ? err.message : err}`);
  }
}

/** The first notes for a meeting are written: its owner hears of it. */
export async function notifyNotesReady(meeting: Meeting): Promise<void> {
  if (!meeting.createdBy) return;
  await notify([{ userId: meeting.createdBy, kind: "notes_ready", meetingId: meeting.id, meetingTitle: meeting.title }]);
}

/** One person's feed and unread count. Empty with no database. */
export async function feedOf(userId: string): Promise<{ unread: number; data: FeedRow[] }> {
  const db = getDb();
  if (!db) return { unread: 0, data: [] };
  const [rows, unread] = await Promise.all([feed.list(db, userId, { limit: FEED_LIMIT }), feed.unreadCount(db, userId)]);
  return {
    unread,
    data: rows.map((r) => ({
      id: r.id,
      kind: r.kind,
      meetingId: r.meeting_id,
      meetingTitle: r.meeting_title,
      actorName: r.actor_name,
      readAt: r.read_at ? new Date(r.read_at).toISOString() : null,
      createdAt: new Date(r.created_at).toISOString(),
    })),
  };
}

export async function markRead(userId: string, ids?: string[]): Promise<number> {
  const db = getDb();
  return db ? feed.markRead(db, userId, ids) : 0;
}

export async function clearFeed(userId: string, ids?: string[]): Promise<number> {
  const db = getDb();
  return db ? feed.clear(db, userId, ids) : 0;
}

/** The wire the bell's settings read. No email choices: see the header. */
export async function preferencesOf(userId: string): Promise<EmailPreferences> {
  const db = getDb();
  if (!db) {
    return { mail: false, settingsHref: null, topics: TOPIC_LIST.map((t) => ({ id: t.id, label: t.label, hint: t.hint, offers: t.offers, email: t.defaults.email, own: false, inbox: t.defaults.inbox })) };
  }
  return preferences.preferencesOf(db, userId, TOPIC_LIST, { mail: false });
}

/** Stores a change already read by `readPreferencesChange`. */
export async function applyPreferences(userId: string, change: PreferencesChange): Promise<void> {
  const db = getDb();
  if (db) await preferences.apply(db, userId, TOPIC_LIST, change);
}

/** Drops every row older than 30 days. */
export async function sweepNotifications(now = Date.now()): Promise<number> {
  const db = getDb();
  if (!db) return 0;
  return feed.sweep(db, { olderThan: new Date(now - KEEP_DAYS * 24 * 60 * 60 * 1000) });
}

const FIRST_RUN_MS = 10 * 60 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;
let started = false;

/** Started once from instrumentation.ts; a no-op on every later call. */
export function startNotificationSweepLoop(): void {
  if (started) return;
  started = true;
  const tick = () =>
    void sweepNotifications()
      .then((n) => n && console.log(`[notifications] swept ${n} past ${KEEP_DAYS} days`))
      .catch(() => {});
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
