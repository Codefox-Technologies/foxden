import { sql } from "drizzle-orm";
import { composeEmail } from "@codefox/shared/email/compose";
import { LINK_FALLBACK, productEmailBrand } from "@codefox/shared/email/shell";
import { config } from "@/lib/config";
import type { Database } from "@/lib/db/client";
import { NOTIFICATION_TOPICS, type NotificationKind, notificationText } from "@/lib/domain/notification-words";
import { BYLINE } from "./reply-template";
import type { EmailMessage } from "./transport";
import { organisationName } from "@/lib/org";

// The bell's email half (migration 0034). `notify` (lib/domain/notifications.ts) queues a row in the event's own
// transaction for each person who chose email "now" for that topic; the worker drains the queue here. Each row is
// claimed once under a row lock and never retried, as a visitor's reply email is: a failed send is recorded as a code.
// The address, the subject and whether the person may still see the inbox are read at send time, so a teammate who
// lost access between the event and the send is not mailed.

export type Sender = (message: EmailMessage, displayName: string) => Promise<unknown>;

/** Sent rows are kept this long, for the cool-down and for anyone asking what went out. */
const KEEP_DAYS = 30;

export type StaffNotificationEmail = {
  orgName: string;
  kind: NotificationKind;
  actorName: string;
  subject: string;
  inboxName: string;
  conversationUrl: string;
};

export function conversationUrl(baseUrl: string, conversationId: string): string {
  return `${baseUrl.replace(/\/$/, "")}/inbox?conversation=${encodeURIComponent(conversationId)}`;
}

function clip(value: string, max: number): string {
  const flat = value.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/** What happened, on which conversation, and a link to it. Pure: nothing here reads the database or the environment. */
export function renderStaffNotificationEmail(input: StaffNotificationEmail): { subject: string; html: string; text: string } {
  const what = notificationText(input.kind, input.actorName);
  const topic = clip(input.subject, 80) || "(no subject)";
  const where = `In ${input.inboxName}: ${topic}`;
  const why = `You're getting this because you chose email for "${NOTIFICATION_TOPICS[input.kind].label}". Change it from the bell in the sidebar, under Notification settings.`;
  const mail = composeEmail({
    brand: productEmailBrand("communications", { name: input.orgName }),
    preheader: where,
    title: what,
    body: [where],
    action: { url: input.conversationUrl, label: "Open the conversation", fallbackLabel: LINK_FALLBACK },
    footer: [why],
    byline: BYLINE,
  });
  return { subject: `${what}: ${topic}`, ...mail };
}

type Claimed = {
  id: string; kind: NotificationKind; actor_name: string; conversation_id: string;
  email: string; subject: string; inbox_name: string; eligible: boolean;
};

/** Sends up to `limit` queued emails and says how many went out. */
export async function processStaffNotificationEmails(db: Database, send: Sender, limit = 10): Promise<number> {
  await db.execute(sql`delete from staff_notification_emails where sent_at < now() - ${`${KEEP_DAYS} days`}::interval`);
  const claimed = (await db.execute(sql`
    with due as (
      select id from staff_notification_emails where sent_at is null
      order by created_at limit ${limit} for update skip locked
    ), claimed as (
      update staff_notification_emails e set sent_at = clock_timestamp() from due where e.id = due.id
      returning e.id, e.user_id, e.kind, e.actor_name, e.conversation_id
    )
    select claimed.id, claimed.kind, claimed.actor_name, claimed.conversation_id, u.email, c.subject, i.name as inbox_name,
      (u.status = 'active' and u.kind = 'person'
        and (u.role = 'admin' or exists (select 1 from inbox_grants g where g.inbox_id = c.inbox_id and g.user_id = u.id))) as eligible
    from claimed
    join users u on u.id = claimed.user_id
    join conversations c on c.id = claimed.conversation_id
    join inboxes i on i.id = c.inbox_id
  `)) as unknown as Claimed[];
  const { BASE_URL } = config();
  const orgName = organisationName();
  let sent = 0;
  for (const row of claimed) {
    let error: string | null = null;
    if (!row.eligible) error = "recipient_ineligible";
    else if (!(row.kind in NOTIFICATION_TOPICS)) error = "unknown_kind";
    else {
      try {
        const rendered = renderStaffNotificationEmail({
          orgName, kind: row.kind, actorName: row.actor_name, subject: row.subject, inboxName: row.inbox_name,
          conversationUrl: conversationUrl(BASE_URL, row.conversation_id),
        });
        await send({ to: row.email, ...rendered }, orgName);
        sent++;
      } catch (failure) {
        error = failure instanceof Error && /^[a-z0-9_.:-]{1,64}$/.test(failure.message) ? failure.message : "send_failed";
      }
    }
    if (error) await db.execute(sql`update staff_notification_emails set last_error = ${error} where id = ${row.id}`);
  }
  return sent;
}
