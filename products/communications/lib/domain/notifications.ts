import { createInbox } from "@codefox/shared/notifications/inbox";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle";
import { type SQL, sql } from "drizzle-orm";
import { decideAccess } from "@/lib/access/feed";
import type { Database } from "@/lib/db/client";
import { deliverStaffNotices } from "@/lib/email/staff-notifications";
import { emailAvailable } from "@/lib/email/transport";
import { mentionedIn, NOTIFICATION_TONES, TOPIC_LIST, type NotificationKind, notificationText, WAITING_KINDS } from "./notification-words";

/**
 * The staff bell, on the suite's inbox (`@codefox/shared/notifications/inbox`, migration 0038). `notify` is called from
 * each event's own write path, inside its transaction, so a notice commits or rolls back with the change it reports:
 *
 * - `appendIncomingMessage` (lib/domain/incoming.ts): a new conversation, from any channel, and a visitor writing again;
 * - `updateConversation` (lib/domain/staff.ts): an assignment by someone else;
 * - `sendStaffMessage` (lib/domain/staff.ts): an @mention in an internal note;
 * - `processOwnerLookups` (lib/domain/owner-notice.ts): somebody using the email of a client this person has in Fennec;
 * - `noteWorkFinished` (lib/work/service.ts): an item made from a conversation is finished;
 * - `checkKnowledgePages` (lib/knowledge/pages.ts), to the managers: a page Support answers from has changed;
 * - `handoff` (lib/ai/agent.ts): the agent handing a conversation to people.
 *
 * A recipient is always an active person (never an agent) who can see the conversation's inbox, and never the person
 * who acted. The inbox then applies each person's choices: whether a notice is written, and whether it is mailed.
 */
export const inbox = createInbox({ topics: TOPIC_LIST, deliver: deliverStaffNotices, mail: emailAvailable() });

/** The inbox over a connection or transaction of Culpeo's. */
export const conn = (db: Database) => drizzleRunner(db as never);

/** How long a notice stays in the bell. The worker sweeps what is older, hourly. */
export const KEEP_DAYS = 30;

const clip = (value: string, max: number) => {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
};

export async function notify(
  tx: Database,
  input: {
    kind: NotificationKind;
    conversationId: string;
    actorName: string;
    /** The staff member who acted, who is never told about it. Null for a visitor or the agent. */
    actorUserId?: string | null;
    /** The line under the sentence, given the inbox's name. Left out: the inbox and the conversation's subject. */
    body?: (inboxName: string) => string;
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
  const found = (await tx.execute(sql`
    select u.id::text as id, c.subject, i.name as inbox_name
    from conversations c
    join inboxes i on i.id = c.inbox_id
    join users u on u.status = 'active' and u.kind = 'person'
      and (u.role = 'admin' or exists (select 1 from inbox_grants g where g.inbox_id = c.inbox_id and g.user_id = u.id))
    where c.id = ${input.conversationId}
      and u.id is distinct from ${input.actorUserId ?? null}::uuid
      and ${who}
  `)) as unknown as { id: string; subject: string | null; inbox_name: string }[];
  // A notice names a customer, and may be emailed: nobody whose access was taken away in Foxden Admin is told.
  const allowed = await Promise.all(found.map(async (row) => (await decideAccess(row.id)).allow));
  const rows = found.filter((_, i) => allowed[i]);
  if (rows.length === 0) return;
  // An unread notice of the same kind on the same conversation already says it, so a second folds into it (five visitor
  // lines are one "wrote again", counted) and carries the newest words. Across the kinds, `showOne` leaves one in sight.
  const waiting = WAITING_KINDS.includes(input.kind);
  const people = rows.map((row) => row.id);
  if (waiting) await settleHidden(tx, input.conversationId, people);
  await inbox.notify(conn(tx), {
    to: people,
    topic: input.kind,
    title: notificationText(input.kind, input.actorName),
    body: input.body?.(rows[0]!.inbox_name) ?? `In ${rows[0]!.inbox_name}: ${clip(rows[0]!.subject ?? "", 80) || "(no subject)"}`,
    href: `/inbox?conversation=${encodeURIComponent(input.conversationId)}`,
    actorName: input.actorName,
    tone: NOTIFICATION_TONES[input.kind],
    groupKey: `${input.kind}:${input.conversationId}`,
  });
  if (waiting) await showOne(tx, input.kind, input.conversationId, people);
}

const inList = (values: readonly string[]) => sql.join(values.map((value) => sql`${value}`), sql`, `);
const waitingKeys = (conversationId: string) => inList(WAITING_KINDS.map((kind) => `${kind}:${conversationId}`));

/**
 * One waiting conversation is one notice in the bell. Each kind keeps its own row, so what a person chose for it (the
 * bell, an email, once until they read it) holds as ever; `showOne` leaves only one of those rows in sight.
 *
 * Before a new one is written: the rows out of sight behind a notice this person has since read or cleared are read
 * too, so the next is new to them. A kind they keep out of their bell has no such notice and is left as it is.
 */
async function settleHidden(tx: Database, conversationId: string, people: readonly string[]): Promise<void> {
  await tx.execute(sql`
    update inbox_notices n set read_at = now()
    where n.user_id in (${inList(people)}) and n.group_key in (${waitingKeys(conversationId)}) and n.read_at is null and not n.in_inbox
      and not exists (select 1 from inbox_choices c where c.user_id = n.user_id and c.topic = n.topic and not c.inbox)
      and not exists (select 1 from inbox_notices v where v.user_id = n.user_id and v.group_key in (${waitingKeys(conversationId)}) and v.read_at is null and v.in_inbox)`);
}

/** The newest stays in sight, except that an unread "this is your client" does, moved up: only it names the client. */
async function showOne(tx: Database, kind: NotificationKind, conversationId: string, people: readonly string[]): Promise<void> {
  const keys = waitingKeys(conversationId);
  await tx.execute(sql`
    with told as (
      select n.id, n.user_id from inbox_notices n
      where n.user_id in (${inList(people)}) and n.group_key = ${`${kind}:${conversationId}`} and n.read_at is null
        and not exists (select 1 from inbox_choices c where c.user_id = n.user_id and c.topic = n.topic and not c.inbox)
    ), shown as (
      select told.user_id, coalesce(client.id, told.id) as id from told
      left join inbox_notices client on client.user_id = told.user_id and client.group_key = ${`client_conversation:${conversationId}`}
        and client.read_at is null and client.in_inbox
    )
    update inbox_notices n set in_inbox = (n.id = shown.id), created_at = case when n.id = shown.id then now() else n.created_at end
    from shown where n.user_id = shown.user_id and n.group_key in (${keys})`);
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
