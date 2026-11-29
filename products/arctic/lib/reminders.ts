import "server-only";
import { randomUUID } from "node:crypto";
import { getDb, getMeetingById, type Sql } from "./db";
import { PLAYGROUND_REMINDER_REFUSAL, playgroundOn } from "./playground";

/**
 * Reminders — "bring this up in my next call".
 *
 * You think of something between meetings, hand it to Arctic (the MCP tools
 * `remind_in_meeting` / `list_reminders` / `cancel_reminder`), and the bot
 * posts it into the chat of the next call it joins for you. `match` narrows it
 * to meetings whose title contains that text, which is how "in the next daily"
 * is expressed — without it the note goes to whichever call comes first.
 *
 * Scoping is by meeting OWNER (`meetings.created_by`), i.e. the person whose
 * calendar connection dispatched the bot, or whoever pressed the button. That
 * is the only identity a dispatch carries; a reminder is never delivered to a
 * meeting somebody else's account sent the bot to.
 *
 * Delivery is one-shot and claimed AFTER the dispatch lands (see lib/bot.ts):
 * a dispatch that throws leaves the row pending for the next attempt, and the
 * delivered row is kept as the record of which meeting it went to.
 *
 * No in-memory fallback: like the OAuth store, this is DB-only. Without
 * DATABASE_URL there are no reminders and dispatch reads an empty list.
 */

export const MAX_REMINDER_TEXT = 400;
export const MAX_PENDING = 20;

export interface Reminder {
  id: string;
  text: string;
  /** Title substring this is waiting for, or null for "the next call". */
  match: string | null;
  createdAt: string;
  deliveredAt: string | null;
  deliveredMeetingId: string | null;
}

interface Row {
  id: string;
  text: string;
  match: string | null;
  created_at: string;
  delivered_at: string | null;
  delivered_meeting_id: string | null;
}

const toReminder = (r: Row): Reminder => ({
  id: r.id,
  text: r.text,
  match: r.match,
  createdAt: r.created_at,
  deliveredAt: r.delivered_at,
  deliveredMeetingId: r.delivered_meeting_id,
});

const select = (db: Sql) => db`select id, text, match, created_at, delivered_at, delivered_meeting_id
  from meeting_reminders`;

/** Thrown for caller mistakes the MCP layer turns into a readable tool error. */
export class ReminderError extends Error {}

export async function addReminder(
  who: { userId: string; orgId: string },
  text: string,
  match?: string | null
): Promise<Reminder> {
  // Off on the playground (lib/playground.ts): the notetaker never posts a stranger's text into a call.
  if (playgroundOn()) throw new ReminderError(PLAYGROUND_REMINDER_REFUSAL);
  const db = getDb();
  if (!db) throw new ReminderError("Reminders need a database: this deployment has none.");
  const body = text.trim();
  if (!body) throw new ReminderError("text is required: what should be raised in the meeting?");
  if (body.length > MAX_REMINDER_TEXT) {
    throw new ReminderError(
      `Too long (${body.length} chars). Reminders are posted into a meeting chat: ` +
        `keep them under ${MAX_REMINDER_TEXT} characters.`
    );
  }
  const [pending] = await db<{ n: number }[]>`
    select count(*) as n from meeting_reminders where user_id = ${who.userId} and delivered_at is null`;
  if (pending.n >= MAX_PENDING) {
    throw new ReminderError(
      `You already have ${pending.n} undelivered reminders: the bot would paste all of them ` +
        "into the next call. Cancel some first (list_reminders / cancel_reminder)."
    );
  }
  const id = `rem_${randomUUID()}`;
  await db`
    insert into meeting_reminders (id, org_id, user_id, text, match)
    values (${id}, ${who.orgId}, ${who.userId}, ${body}, ${match?.trim() || null})`;
  const [row] = await db<Row[]>`${select(db)} where id = ${id}`;
  return toReminder(row);
}

/** A user's own reminders, newest first. Pending only unless asked otherwise. */
export async function listReminders(
  userId: string,
  opts: { includeDelivered?: boolean } = {}
): Promise<Reminder[]> {
  const db = getDb();
  if (!db) return [];
  const where = opts.includeDelivered ? db`` : db`and delivered_at is null`;
  const rows = await db<Row[]>`
    ${select(db)} where user_id = ${userId} ${where} order by created_at desc limit 100`;
  return rows.map(toReminder);
}

/** Delete one of your own pending reminders. False if it isn't yours or already went out. */
export async function cancelReminder(userId: string, id: string): Promise<boolean> {
  const db = getDb();
  if (!db) return false;
  const res = await db`
    delete from meeting_reminders where id = ${id} and user_id = ${userId} and delivered_at is null`;
  return res.count > 0;
}

/**
 * The pending reminders a given meeting should carry — the owner's, oldest
 * first (the order they were thought of is the order they get raised), with
 * `match` treated as a case-insensitive title substring.
 */
export async function remindersForMeeting(meetingId: string): Promise<Reminder[]> {
  // Nothing is carried into a call on the playground, whatever a row says (lib/playground.ts).
  if (playgroundOn()) return [];
  const db = getDb();
  if (!db) return [];
  const m = await getMeetingById(meetingId);
  if (!m?.createdBy) return [];
  const title = (m.title ?? "").toLowerCase();
  const rows = await db<Row[]>`
    ${select(db)} where user_id = ${m.createdBy} and org_id = ${m.orgId ?? ""} and delivered_at is null
    order by created_at asc`;
  return rows.map(toReminder).filter((r) => !r.match || title.includes(r.match.toLowerCase()));
}

/** Stamp reminders as delivered to a meeting. Called once its dispatch succeeded. */
export async function markRemindersDelivered(ids: string[], meetingId: string): Promise<void> {
  const db = getDb();
  if (!db || ids.length === 0) return;
  await db`
    update meeting_reminders
       set delivered_at = arctic_now(), delivered_meeting_id = ${meetingId}
     where id in ${db(ids)} and delivered_at is null`;
}
