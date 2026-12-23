import "server-only";
import { createInbox, type InboxConn, type NoticeDraft, type TopicSpec } from "@codefox/shared/notifications/inbox.ts";
import { ON_OFF, type NoticeExtra } from "@codefox/shared/notifications/email.ts";
import { getDb } from "./db";
import { playgroundOn } from "./playground";
import type { Meeting, MeetingStatus } from "./types";

/**
 * The bell's notices (schema.pg.sql `inbox_notices`, `inbox_choices`), over the suite's one inbox
 * (`@codefox/shared/notifications/inbox`): the same table, verbs and wire as every other product's bell. This file
 * keeps only what is Arctic's own: who is told, the words, and the topics.
 *
 * Five events, in four topics, each written server-side where it happens:
 *
 *  - the notetaker could not join one of your meetings, or is waiting in a lobby only a person can open. Written by
 *    `applyStatus` (lib/webhook-handlers.ts) on the status moving there, which is where the bot's own report and the
 *    reaper's registry check both land, and by the calendar sweep's missed join window (lib/sync.ts).
 *  - somebody shared a meeting with you by address. Written beside the share email (PATCH /api/meetings/[id], MCP
 *    update_meeting).
 *  - the first notes for a meeting you own are written (lib/enhance-queue.ts, the moment that also announces the
 *    meeting ended).
 *  - the CRM never took the lead a booking link was to make (lib/booking.ts, once its tries are spent).
 *
 * Arctic sends no notice email (`mail` is off): the share email is the share's own, sent as before to every new
 * address, and nothing else is mailed. Who and what (product owner, "be careful of what we send people
 * outside of the org"): a notice is written only for an active, signed-in member of this workspace, resolved by id; a
 * guest or any address that is not a member gets no notice. A notice holds the meeting's title and, for a share, the
 * sharer's display name, in fixed sentences: never transcript text, a summary, an email address, a bot or provider
 * error, or a meeting link.
 *
 * A write never throws: the bell must not cost a webhook, a share or the notes.
 */

const offers = ["now", "off"] as const;
const defaults = { inbox: true, email: "off" } as const;

/** In the order the settings draw them. */
export const TOPICS = [
  { id: "calendar", label: "Your calendar", hint: "Its connection stops working and needs you to reconnect it.", offers, defaults },
  { id: "bot", label: "The notetaker", hint: "It could not join one of your meetings, or is waiting in the lobby for you to let it in.", offers, defaults },
  { id: "shared", label: "Shared with you", hint: "Someone shares a meeting with you.", offers, defaults },
  { id: "booking", label: "Booking links", hint: "Someone booked a meeting with you and could not be added to the CRM.", offers, defaults },
  { id: "notes", label: "Notes ready", hint: "The notes for a meeting you own are written.", offers, defaults },
] satisfies TopicSpec[];

/**
 * The owner's recap mails (`./recap-email.ts`), beside the topics wherever a person chooses what reaches them. Not
 * offered where none can be sent. Imported when asked: that module reads the mail and the meetings, which the callers
 * that only write a notice do not need.
 */
const extras = {
  async read(userId: string): Promise<NoticeExtra[]> {
    const recap = await import("./recap-email");
    if (playgroundOn() || !recap.recapAvailability().available) return [];
    const [own, invitees] = await Promise.all([recap.getRecapPreference(userId), recap.getInviteesRecapPreference(userId)]);
    return [
      { id: "recap", label: "Recap by email", hint: "The summary, decisions and action items of each meeting you own, once its notes are ready.", value: own ? "on" : "off", options: ON_OFF },
      { id: "recap-invitees", label: "Recap to the people you invite", hint: "Colleagues who can open the meeting, never anyone outside. A private meeting's recap goes to you alone.", value: invitees ? "on" : "off", options: ON_OFF },
    ];
  },
  async write(userId: string, change: Record<string, string>): Promise<void> {
    const recap = await import("./recap-email");
    if (change.recap) await recap.setRecapPreference(userId, change.recap === "on");
    if (change["recap-invitees"]) await recap.setInviteesRecapPreference(userId, change["recap-invitees"] === "on");
  },
};

export const inbox = createInbox({ topics: TOPICS, mail: false, extras });

/** The inbox's database; Arctic's routes and tools all read the same one. */
export function inboxConn(): InboxConn {
  const db = getDb();
  if (!db) throw new Error("notifications: no database");
  return db;
}

const KEEP_DAYS = 30;

/** The meeting's page, as the rail opens it. */
const pageOf = (meeting: Pick<Meeting, "id">) => `/?meeting=${encodeURIComponent(meeting.id)}`;
const nameOf = (meeting: Pick<Meeting, "title">) => meeting.title?.trim() || "your meeting";

/**
 * Writes this notice for each of these people who is an active member here and kept the topic on. Never throws:
 * logged by topic only, and the caller carries on.
 */
async function tell(to: readonly string[], draft: Omit<NoticeDraft, "to">): Promise<void> {
  if (to.length === 0) return;
  try {
    const db = getDb();
    if (!db) return;
    // Only a signed-in member of this workspace has a bell: an id that is not an active person here (a guest, an
    // agent, a no-sign-in install's "system") gets nothing.
    const people = await db<{ id: string }[]>`select id from users where id = any(${[...new Set(to)]}) and deactivated_at is null and kind = 'person'`;
    await inbox.notify(inboxConn(), { ...draft, to: people.map((p) => p.id) });
  } catch (err) {
    console.error(`[notifications] write failed (${draft.topic}): ${err instanceof Error ? err.message : err}`);
  }
}

const ALERTING: Partial<Record<MeetingStatus, (name: string) => Omit<NoticeDraft, "to">>> = {
  failed: (name) => ({ topic: "bot", tone: "danger", title: `The notetaker couldn't join ${name}`, body: "Open the meeting to see why and try again." }),
  waiting_admission: (name) => ({
    topic: "bot",
    tone: "warning",
    title: `Admit the notetaker to ${name}`,
    body: "It is waiting in the lobby. Let it in from the meeting's participants list.",
  }),
};

/**
 * These meetings were given up on by a sweep, which writes the status itself: each owner hears of it. One with
 * something said in it was joined, so it says the notetaker stopped rather than that it never came.
 */
export async function notifyBotsLost(lost: ReadonlyArray<Pick<Meeting, "id" | "title" | "createdBy"> & { spoken?: boolean }>): Promise<void> {
  for (const m of lost) {
    if (!m.createdBy) continue;
    const words: Omit<NoticeDraft, "to"> = m.spoken
      ? { topic: "bot", tone: "danger", title: `The notetaker stopped during ${nameOf(m)}`, body: "What it heard until then is on the meeting." }
      : ALERTING.failed!(nameOf(m));
    await tell([m.createdBy], { ...words, href: pageOf(m) });
  }
}

/**
 * The notetaker's news for the meeting's owner, when a status write moved the meeting into `failed` or
 * `waiting_admission`. A status that was already there (the bot's outbox redelivers) is not news; nor is a meeting
 * with no owner to tell.
 */
export async function notifyBotStatus(before: Pick<Meeting, "status">, after: Meeting): Promise<void> {
  const words = ALERTING[after.status];
  if (!words || before.status === after.status || !after.createdBy) return;
  await tell([after.createdBy], { ...words(nameOf(after)), href: pageOf(after) });
}

/** People in the workspace have been shared this meeting: each hears of it from the sharer, by name. */
export async function announceShared(to: readonly string[], meeting: Pick<Meeting, "id" | "title">, actorName: string | null): Promise<void> {
  await tell(to, { topic: "shared", tone: "accent", title: `${actorName || "Someone"} shared ${nameOf(meeting)} with you`, href: pageOf(meeting), actorName });
}

/**
 * Newly shared addresses that are people in the meeting's workspace get a notice (an address with no account here has
 * only the email). Never the sharer.
 */
export async function notifyShared(meeting: Meeting, addresses: readonly string[], sharer: { userId: string; orgId: string }): Promise<void> {
  if (addresses.length === 0) return;
  try {
    const db = getDb();
    if (!db) return;
    const lower = [...new Set(addresses.map((a) => a.toLowerCase()))];
    const people = await db<{ id: string }[]>`
      select id from users where lower(email) = any(${lower}) and org_id = ${meeting.orgId ?? sharer.orgId} and id <> ${sharer.userId}`;
    const [me] = await db<{ name: string | null; email: string }[]>`select name, email from users where id = ${sharer.userId}`;
    await announceShared(people.map((p) => p.id), meeting, me ? me.name || me.email : null);
  } catch (err) {
    console.error(`[notifications] share notice failed for meeting=${meeting.id}: ${err instanceof Error ? err.message : err}`);
  }
}

/** The first notes for a meeting are written: its owner hears of it. */
export async function notifyNotesReady(meeting: Pick<Meeting, "id" | "title" | "createdBy">): Promise<void> {
  if (!meeting.createdBy) return;
  await tell([meeting.createdBy], { topic: "notes", tone: "success", title: `Notes are ready for ${nameOf(meeting)}`, href: pageOf(meeting) });
}

/** This person's calendar connection stopped working, and only they can bring it back. */
export async function notifyCalendarStopped(userId: string): Promise<void> {
  await tell([userId], {
    topic: "calendar",
    tone: "danger",
    title: "Your calendar stopped syncing",
    body: "Reconnect it to keep your meetings up to date and the notetaker joining.",
    href: "/settings/calendar",
    groupKey: "calendar-stopped",
  });
}

/** This person's calendar, connected in Fennec, is followed here too. */
export async function notifyCalendarCopied(userId: string): Promise<void> {
  await tell([userId], {
    topic: "calendar",
    tone: "neutral",
    title: "Your calendar from Fennec is now in Arctic too",
    body: "Only you see it. No meeting is recorded or shared unless you choose to. You can disconnect it in Settings.",
    href: "/settings/calendar",
    groupKey: "calendar-copied",
  });
}

/** A meeting was booked with this person and the lead it was to make never reached the CRM. */
export async function notifyLeadLost(booking: { userId: string; title: string }): Promise<void> {
  await tell([booking.userId], {
    topic: "booking",
    tone: "danger",
    title: `A booking of ${nameOf(booking)} did not reach the CRM`,
    body: "The meeting stands. Add the guest to the CRM by hand: who they are is on the event in your calendar.",
    href: "/?view=booking",
  });
}

const FIRST_RUN_MS = 10 * 60 * 1000;
const EVERY_MS = 6 * 60 * 60 * 1000;
let started = false;

/** Started once from instrumentation.ts; a no-op on every later call. Drops every notice older than 30 days. */
export function startNotificationSweepLoop(): void {
  if (started) return;
  started = true;
  const tick = () =>
    void inbox
      .sweep(inboxConn(), new Date(Date.now() - KEEP_DAYS * 24 * 60 * 60 * 1000))
      .then((n) => n && console.log(`[notifications] swept ${n} past ${KEEP_DAYS} days`))
      .catch(() => {});
  setTimeout(tick, FIRST_RUN_MS).unref();
  setInterval(tick, EVERY_MS).unref();
}
