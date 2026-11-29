import { createNotificationStore } from "@codefox/shared/notifications/store";
import { eq, inArray, type SQL, sql } from "drizzle-orm";
import type { StaffUser } from "@/lib/auth/types";
import type { Database } from "@/lib/db/client";
import { conversations, inboxes, staffNotifications } from "@/lib/db/schema";
import { fanOut, notificationPreferences } from "./notification-preferences";
import { mentionedIn, NOTIFICATION_TOPICS, type NotificationKind, notificationText } from "./notification-words";

/**
 * The staff bell's feed (migration 0033). `notify` is called from each event's own write path, inside its
 * transaction, so a notification commits or rolls back with the change it reports:
 *
 * - `appendIncomingMessage` (lib/domain/incoming.ts): a new conversation, from any channel, and a visitor writing again;
 * - `updateConversation` (lib/domain/staff.ts): an assignment by someone else;
 * - `sendStaffMessage` (lib/domain/staff.ts): an @mention in an internal note;
 * - `handoff` (lib/ai/agent.ts): the agent handing a conversation to people.
 *
 * One row per recipient. A recipient is always an active person (never an agent) who can see the conversation's
 * inbox, and never the person who acted. Each person's settings (migration 0034) then decide whether that row is
 * written, and whether an email is queued for them, in the same transaction.
 */

export type NotificationRow = {
  id: string;
  kind: NotificationKind;
  conversationId: string | null;
  /** The conversation's subject and inbox name, read live; null once the conversation is gone. */
  subject: string | null;
  inboxName: string | null;
  actorName: string | null;
  text: string;
  readAt: string | null;
  createdAt: string;
};

/** How many rows the bell reads, and how long one is kept (`sweepNotifications` drops what is older). */
const FEED_LIMIT = 50;
const KEEP_DAYS = 30;
/** One email per person per kind per conversation in this window, however many times it happens. */
export const EMAIL_COOLDOWN_SECONDS = 15 * 60;

export async function notify(
  tx: Database,
  input: {
    kind: NotificationKind;
    conversationId: string;
    actorName: string;
    /** The staff member who acted, who is never told about it. Null for a visitor or the agent. */
    actorUserId?: string | null;
    /** Who, among those who can see the inbox: everyone, the conversation's assignee, or these people. */
    /** `holder`: the assignee, or while nobody holds it and people (not the agent) are handling it, everyone. */
    to: "everyone" | "assignee" | "assignee_or_everyone" | "holder" | string[];
  },
): Promise<void> {
  const { to } = input;
  if (Array.isArray(to) && to.length === 0) return;
  const who: SQL =
    to === "everyone" ? sql`true`
      : to === "assignee" ? sql`u.id = c.assignee_id`
        : to === "assignee_or_everyone" ? sql`(c.assignee_id is null or u.id = c.assignee_id)`
          : to === "holder" ? sql`(u.id = c.assignee_id or (c.assignee_id is null and c.handled_by = 'people'))`
          : sql`u.id in (${sql.join(to.map((id) => sql`${id}::uuid`), sql`, `)})`;
  // ponytail: an unread row of the same kind on the same conversation already says it, so a second is not written
  // (five visitor lines are one "wrote again"). The row keeps the first one's time. The same person is not emailed
  // twice about one thing: not inside the cool-down, and not again while the row they were mailed about is unread. An
  // unread row nobody mailed (email was off when it was written) does not stop the first email.
  const rows = (await tx.execute(sql`
    select u.id, c.inbox_id,
      exists (
        select 1 from staff_notifications n
        where n.user_id = u.id and n.conversation_id = c.id and n.kind = ${input.kind} and n.read_at is null
      ) as told,
      exists (
        select 1 from staff_notification_emails e
        where e.user_id = u.id and e.conversation_id = c.id and e.kind = ${input.kind}
          and (e.created_at > now() - make_interval(secs => ${EMAIL_COOLDOWN_SECONDS})
            or e.created_at >= (
              select min(n.created_at) from staff_notifications n
              where n.user_id = u.id and n.conversation_id = c.id and n.kind = ${input.kind} and n.read_at is null
            ))
      ) as mailed
    from conversations c
    join users u on u.status = 'active' and u.kind = 'person'
      and (u.role = 'admin' or exists (select 1 from inbox_grants g where g.inbox_id = c.inbox_id and g.user_id = u.id))
    where c.id = ${input.conversationId}
      and u.id is distinct from ${input.actorUserId ?? null}::uuid
      and ${who}
  `)) as unknown as { id: string; inbox_id: string; told: boolean; mailed: boolean }[];
  if (rows.length === 0) return;
  // Each person's choice for this kind (migration 0034), read in the same transaction as the writes it decides.
  const wants = await notificationPreferences.wants(tx, rows.map((row) => row.id), NOTIFICATION_TOPICS[input.kind]);
  const { feed, mail } = fanOut(rows, wants);
  const inboxId = rows[0]!.inbox_id;
  const text = notificationText(input.kind, input.actorName);
  if (feed.length) {
    await tx.execute(sql`
      insert into staff_notifications (user_id, kind, conversation_id, inbox_id, actor_name, text)
      values ${sql.join(feed.map((id) => sql`(${id}::uuid, ${input.kind}, ${input.conversationId}::uuid, ${inboxId}::uuid, ${input.actorName}, ${text})`), sql`, `)}
    `);
  }
  // The email half is queued here and sent by the worker (lib/email/staff-notifications.ts), so a rolled-back change
  // mails nobody and a slow provider never holds the event's transaction open.
  if (mail.length) {
    await tx.execute(sql`
      insert into staff_notification_emails (user_id, kind, conversation_id, actor_name)
      values ${sql.join(mail.map((id) => sql`(${id}::uuid, ${input.kind}, ${input.conversationId}::uuid, ${input.actorName})`), sql`, `)}
    `);
  }
}

/** The people an internal note @mentions, among those who can see its inbox, told in the note's transaction. */
export async function notifyMentions(tx: Database, conversationId: string, body: string, author: { id: string; name: string }): Promise<void> {
  if (!body.includes("@")) return;
  const people = (await tx.execute(sql`
    select u.id, u.name from conversations c
    join users u on u.status = 'active' and u.kind = 'person'
      and (u.role = 'admin' or exists (select 1 from inbox_grants g where g.inbox_id = c.inbox_id and g.user_id = u.id))
    where c.id = ${conversationId} and u.id <> ${author.id}::uuid
  `)) as unknown as { id: string; name: string }[];
  const tagged = mentionedIn(body, people).map((person) => person.id);
  await notify(tx, { kind: "note_mention", conversationId, actorName: author.name, actorUserId: author.id, to: tagged });
}

/** The suite's notification store (`@codefox/shared/notifications/store`) over `staff_notifications`. */
const store = createNotificationStore({ table: staffNotifications });

/** Only on inboxes the person can still see: a grant revoked after a row was written takes the row out of the feed. */
function visibleTo(actor: StaffUser): SQL {
  return sql`(${actor.role === "admin"} or ${staffNotifications.inboxId} is null or exists (
    select 1 from inbox_grants g where g.inbox_id = ${staffNotifications.inboxId} and g.user_id = ${actor.id}
  ))`;
}

/**
 * The signed-in person's latest rows. Only their own, and only on inboxes they can still see (`visibleTo`). Reading
 * prunes nothing: old rows go in `sweepNotifications`, run by the worker.
 */
export async function listNotifications(db: Database, actor: StaffUser): Promise<NotificationRow[]> {
  const rows = await store.list(db, actor.id, { limit: FEED_LIMIT, where: visibleTo(actor) });
  // The conversation's subject and inbox name are read live, in one more query for the rows this page holds.
  const live = rows.length
    ? await db
        .select({ id: staffNotifications.id, subject: conversations.subject, inboxName: inboxes.name })
        .from(staffNotifications)
        .leftJoin(conversations, eq(conversations.id, staffNotifications.conversationId))
        .leftJoin(inboxes, eq(inboxes.id, staffNotifications.inboxId))
        .where(inArray(staffNotifications.id, rows.map((row) => row.id)))
    : [];
  const names = new Map(live.map((row) => [row.id, row]));
  return rows.map((row) => ({
    id: row.id,
    kind: row.kind as NotificationKind,
    conversationId: row.conversationId,
    subject: names.get(row.id)?.subject ?? null,
    inboxName: names.get(row.id)?.inboxName ?? null,
    actorName: row.actorName,
    text: row.text,
    readAt: row.readAt ? row.readAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
  }));
}

/** Marks these (or all) of the person's rows read. Another person's ids match nothing. */
export async function markNotificationsRead(db: Database, actor: StaffUser, ids?: string[]): Promise<number> {
  return store.markRead(db, actor.id, ids);
}

/** Clears (deletes) these (or all) of the person's rows. Another person's ids match nothing. */
export async function clearNotifications(db: Database, actor: StaffUser, ids?: string[]): Promise<number> {
  return store.clear(db, actor.id, ids);
}

/** Drops every row past its 30 days, a batch at a time. Run by the worker, never on a read path. */
export async function sweepNotifications(db: Database, now: Date = new Date()): Promise<number> {
  return store.sweep(db, { olderThan: new Date(now.getTime() - KEEP_DAYS * 24 * 60 * 60 * 1000) });
}
