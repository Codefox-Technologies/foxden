import { composeEmail } from "@codefox/shared/email/compose";
import { LINK_FALLBACK, productEmailBrand } from "@codefox/shared/email/shell";
import type { InboxConn, Notice, NoticeMail } from "@codefox/shared/notifications/inbox";
import { toRunner } from "@codefox/shared/notifications/inbox-sql";
import { config } from "@/lib/config";
import { NOTIFICATION_KINDS, NOTIFICATION_TOPICS, type NotificationKind } from "@/lib/domain/notification-words";
import { organisationName } from "@/lib/org";
import { BYLINE } from "./reply-template";
import { emailAvailable, sendEmail } from "./transport";

// `deliver` is called inside the event's transaction, so this sends without waiting: a slow provider never holds the
// transaction open. A failed send is logged as a code and never retried; the notice is in the bell either way.

type StaffNoticeEmail = {
  orgName: string;
  notice: Pick<Notice, "topic" | "title" | "body">;
  /** Where "Open" goes: this install's origin plus the notice's path. */
  url: string;
};

/** What happened and where, with a link to it. Pure: nothing here reads the database or the environment. */
export function renderStaffNoticeEmail(input: StaffNoticeEmail): { subject: string; html: string; text: string } {
  const { notice } = input;
  const topic = NOTIFICATION_TOPICS[notice.topic as NotificationKind];
  const why = `You're getting this because you chose email for "${topic?.label ?? notice.topic}". Change it from the bell in the sidebar, under Notification settings.`;
  const mail = composeEmail({
    brand: productEmailBrand("communications", { name: input.orgName }),
    preheader: notice.body ?? notice.title,
    title: notice.title,
    body: notice.body ? [notice.body] : [],
    action: { url: input.url, label: "Open the conversation", fallbackLabel: LINK_FALLBACK },
    footer: [why],
    byline: BYLINE,
  });
  return { subject: notice.title, ...mail };
}

/**
 * A notice that folded into an unread one (`count` above 1) was already mailed, so a visitor writing five
 * lines is one email.
 */
export async function deliverStaffNotices(conn: InboxConn, mails: NoticeMail[]): Promise<void> {
  const fresh = mails.filter(({ notice }) => notice.count === 1 && NOTIFICATION_KINDS.includes(notice.topic as NotificationKind));
  if (fresh.length === 0 || !emailAvailable()) return;
  const people = await toRunner(conn)(
    `SELECT id::text AS id, email FROM users WHERE id::text IN (SELECT jsonb_array_elements_text(?::text::jsonb))`,
    [JSON.stringify(fresh.map(({ userId }) => userId))],
  );
  const addresses = new Map(people.map((person) => [String(person.id), String(person.email)]));
  const { BASE_URL } = config();
  const orgName = organisationName();
  for (const { userId, notice } of fresh) {
    const to = addresses.get(userId);
    if (!to) continue;
    const rendered = renderStaffNoticeEmail({ orgName, notice, url: `${BASE_URL.replace(/\/$/, "")}${notice.href ?? "/inbox"}` });
    sendEmail({ to, ...rendered }, orgName).catch(() => console.error("staff_notice_email_failed"));
  }
}
