import { decideAccess } from "@/lib/access/feed";
import { createInbox, type InboxConn, type NoticeMail, type NoticeTone } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import { and, eq, inArray, or } from "drizzle-orm";
import { DESTINATION_WORDS } from "@/app/(admin)/forms/[id]/responses/response-words";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";
import type { DbOrTx } from "@/lib/db/client";
import { db } from "@/lib/db/client";
import { forms, users } from "@/lib/db/schema";
import { renderInboxEmail } from "@/lib/email/templates";
import { enqueueJob } from "@/lib/jobs/service";
import { TOPICS, type TopicId } from "./topics";

type NotificationEvent = "response.submitted" | "response.spam" | "recipient.completed" | "delivery.failed" | "reminder.failed" | "form.full" | "form.busy";

type NotifyArgs = {
  event: NotificationEvent;
  formId: string;
  responseId?: string | null;
  /** A destination's kind ("webhook"), never its address. */
  detail?: string | null;
  /** The signed-in person whose own action this was (accepting a held response): told nothing of it. */
  actorId?: string | null;
};

/** The invited person is never named: a name copied here would outlive the erasure of the recipient's own row. */
const EVENTS: Record<NotificationEvent, { topic: TopicId; tone: NoticeTone; say: (form: string, n: number, kind: string) => string }> = {
  "response.submitted": { topic: "responses", tone: "accent", say: (form, n) => (n > 1 ? `${n} new responses on ${form}` : `New response on ${form}`) },
  "recipient.completed": { topic: "completions", tone: "success", say: (form, n) => (n > 1 ? `${n} invited people completed ${form}` : `An invited person completed ${form}`) },
  "response.spam": { topic: "spam", tone: "warning", say: (form, n) => (n > 1 ? `${n} responses on ${form} held as suspected spam` : `A response on ${form} was held as suspected spam`) },
  "delivery.failed": { topic: "deliveries", tone: "danger", say: (form, n, kind) => (n > 1 ? `${kind} gave up on ${n} deliveries for ${form}` : `${kind} gave up on a delivery for ${form}`) },
  "reminder.failed": { topic: "deliveries", tone: "warning", say: (form, n) => (n > 1 ? `Reminders to ${n} invited people for ${form} could not be emailed` : `A reminder to an invited person for ${form} could not be emailed`) },
  "form.full": { topic: "closing", tone: "warning", say: (form) => `${form} reached its response limit and stopped taking responses` },
  "form.busy": { topic: "spam", tone: "warning", say: (form) => `${form} took over 100 responses in an hour and now asks for a captcha` },
};

/** Where a notice goes: the one response it counts, or the list it is one of. */
export function hrefFor(event: NotificationEvent, formId: string, responseId: string | null, count: number): string {
  const base = `/forms/${formId}`;
  if (event === "delivery.failed") return `${base}/destinations`;
  if (event === "form.full") return `${base}/build`;
  if (event === "form.busy" || event === "reminder.failed") return `${base}/share`;
  if (count === 1 && responseId) return `${base}/responses/${responseId}`;
  return event === "response.spam" ? `${base}/responses?filter=spam` : `${base}/responses`;
}

/** One `email.send` job per person who chose "At once" for the notice's topic: the sentence and a link to it. */
async function mailNotices(_conn: InboxConn, mails: NoticeMail[]): Promise<void> {
  const rows = await db.select({ id: users.id, email: users.email }).from(users).where(inArray(users.id, mails.map((m) => m.userId)));
  const address = new Map(rows.map((r) => [r.id, r.email]));
  const org = orgName();
  for (const { userId, notice } of mails) {
    const to = address.get(userId);
    if (!to) continue;
    const mail = renderInboxEmail({ title: notice.title, body: notice.body, orgName: org, url: notice.href ? `${env().BASE_URL}${notice.href}` : null });
    await enqueueJob(db, "email.send", { to, ...mail, emailType: "notification" });
  }
}

/** The suite's inbox for Pampas. Every topic starts in the bell and off by email, so a deploy mails nobody. */
export const inbox = createInbox({
  topics: TOPICS,
  deliver: mailNotices,
  // Whether this Pampas can send mail at all; the settings modal says so when it cannot.
  get mail() {
    return env().EMAIL_BACKEND !== "none";
  },
});

/** The inbox's connection: Pampas' database. */
export const inboxConn = (dbx: DbOrTx = db) => drizzleRunner(dbx);

/**
 * Best effort, after the event's own transaction committed: it must never fail a respondent's submit or burn
 * a delivery retry.
 */
export async function notifyForm(dbx: DbOrTx, args: NotifyArgs): Promise<void> {
  try {
    const [form] = await dbx.select({ name: forms.name, createdBy: forms.createdBy }).from(forms).where(eq(forms.id, args.formId)).limit(1);
    if (!form) return;
    const everyone = await dbx
      .select({ id: users.id })
      .from(users)
      .where(and(eq(users.kind, "person"), form.createdBy ? or(eq(users.role, "admin"), eq(users.id, form.createdBy)) : eq(users.role, "admin")));
    // Pampas keeps a person's row when Admin takes their access away, so the row's role alone would keep them
    // hearing about responses for good: the access feed's decision (as an API key's creator gate) has the last word.
    const people: string[] = [];
    for (const p of everyone) {
      if (p.id !== args.actorId && (await decideAccess(p.id)).allow) people.push(p.id);
    }
    if (people.length === 0) return;
    const kind = (args.detail && DESTINATION_WORDS[args.detail]) || "A destination";
    const { topic, tone, say } = EVENTS[args.event];
    const groupKey = `${args.event}:${args.formId}`;
    const conn = inboxConn(dbx);
    // An unread notice folds the next event into itself, so each person's sentence is worded for the count it will have.
    const unread = (await conn(`SELECT user_id AS "userId", count FROM inbox_notices WHERE group_key = ? AND read_at IS NULL`, [groupKey])) as Array<{ userId: string; count: number }>;
    const had = new Map(unread.map((r) => [r.userId, Number(r.count)]));
    const byCount = new Map<number, string[]>();
    for (const id of people) {
      const n = (had.get(id) ?? 0) + 1;
      byCount.set(n, [...(byCount.get(n) ?? []), id]);
    }
    for (const [n, to] of byCount) {
      await inbox.notify(conn, { to, topic, tone, groupKey, title: say(form.name, n, kind), href: hrefFor(args.event, args.formId, args.responseId ?? null, n) });
    }
  } catch (err) {
    console.error("notifications: write failed", { event: args.event, formId: args.formId, err });
  }
}

/** How long a notice is kept, read or not. */
export const NOTIFICATION_RETENTION_DAYS = 90;
