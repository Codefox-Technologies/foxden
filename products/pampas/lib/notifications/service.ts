import { decideAccess } from "@/lib/access/feed";
import { createNotificationStore } from "@codefox/shared/notifications/store.ts";
import { createPreferenceStore, type Choice } from "@codefox/shared/notifications/preferences.ts";
import { and, eq, inArray, or, sql } from "drizzle-orm";
import { DESTINATION_WORDS } from "@/app/(admin)/forms/[id]/responses/response-words";
import { env } from "@/lib/config/env";
import { orgName } from "@/lib/config/org";
import type { DbOrTx } from "@/lib/db/client";
import { db } from "@/lib/db/client";
import { forms, notificationPreferences, notifications, recipients, users, type NotificationEvent } from "@/lib/db/schema";
import { renderNoticeEmail } from "@/lib/email/templates";
import { newId } from "@/lib/ids";
import { enqueueJob } from "@/lib/jobs/service";
import { topicFor } from "./topics";

/**
 * The admin shell's notification feed (migration 0017): the channel that
 * reaches the person in the dashboard, beside the form's own destinations.
 *
 * Who hears: the form's creator and every admin, people only (an agent has no
 * dashboard to read it in). Pampas has no per-form sharing, so these are the
 * people a form's news is for.
 *
 * Coalesced per (user, form, event) while unread: the next event bumps the
 * unread row's count and moves it to the top, so a form taking a hundred
 * responses an hour is one row that counts, not a hundred.
 */

export type NotifyArgs = {
  event: NotificationEvent;
  formId: string;
  responseId?: string | null;
  recipientId?: string | null;
  /** A destination's kind ("Webhook"), never its address. */
  detail?: string | null;
  /** The signed-in person whose own action this was (accepting a held response): told nothing of it. */
  actorId?: string | null;
};

/** The suite's notification store (`@codefox/shared/notifications/store`) over Pampas' table. */
const store = createNotificationStore({ table: notifications });

/** Each person's choices per topic (`@codefox/shared/notifications/preferences`, migration 0018). */
export const preferences = createPreferenceStore({ table: notificationPreferences });

/**
 * Who hears an event, and how, by each person's choice for its topic: a feed
 * row for those who keep it in the feed, an email for those who chose "At
 * once". A person with no choice gets the topic's default.
 */
export function fanOut<P extends { id: string }>(people: readonly P[], wants: ReadonlyMap<string, Choice>): { inbox: P[]; email: P[] } {
  return {
    inbox: people.filter((p) => wants.get(p.id)?.inbox !== false),
    email: people.filter((p) => wants.get(p.id)?.email === "now"),
  };
}

/**
 * Writes (or coalesces into) one row per person who should hear, and enqueues
 * an email for each person who asked for one, in one transaction. Best effort:
 * it runs after the event's own transaction committed, and a feed that cannot
 * be written must never fail a respondent's submit or burn a delivery retry.
 *
 * Most events are a respondent's or the worker's (a test-mode preview tells
 * nobody). The one a signed-in person causes, accepting a held response,
 * passes `actorId`, and that person hears nothing of their own action.
 */
export async function notifyForm(dbx: DbOrTx, args: NotifyArgs): Promise<void> {
  try {
    const [form] = await dbx.select({ name: forms.name, createdBy: forms.createdBy }).from(forms).where(eq(forms.id, args.formId)).limit(1);
    if (!form) return;
    const everyone = await dbx
      .select({ id: users.id, email: users.email })
      .from(users)
      .where(and(eq(users.kind, "person"), form.createdBy ? or(eq(users.role, "admin"), eq(users.id, form.createdBy)) : eq(users.role, "admin")));
    // Pampas keeps a person's row when Admin takes their access away, so the row's role alone would keep them
    // hearing about responses for good: the access feed's decision (as an API key's creator gate) has the last word.
    const people: typeof everyone = [];
    for (const p of everyone) {
      if (p.id !== args.actorId && (await decideAccess(p.id)).allow) people.push(p);
    }
    if (people.length === 0) return;
    await dbx.transaction(async (tx) => {
      const heard = fanOut(people, await preferences.wants(tx, people.map((p) => p.id), topicFor(args.event)));
      if (heard.inbox.length > 0) await writeFeedRows(tx, heard.inbox, form.name, args);
      if (heard.email.length > 0) await enqueueNoticeEmails(tx, heard.email, form.name, args);
    });
  } catch (err) {
    console.error("notifications: write failed", { event: args.event, formId: args.formId, err });
  }
}

/** One `email.send` job per person, rendered now: what happened, the form's name, and a link to it. */
async function enqueueNoticeEmails(tx: DbOrTx, people: ReadonlyArray<{ email: string }>, formName: string, args: NotifyArgs): Promise<void> {
  const e = env();
  const mail = renderNoticeEmail({
    event: args.event,
    formName,
    orgName: orgName(),
    url: `${e.BASE_URL}${hrefFor({ event: args.event, formId: args.formId, responseId: args.responseId ?? null, count: 1 })}`,
    destination: args.detail ? DESTINATION_WORDS[args.detail] : null,
  });
  for (const p of people) await enqueueJob(tx, "email.send", { to: p.email, ...mail, emailType: "notification" });
}

/** One feed row per person, coalesced into their unread row for this form and event. */
async function writeFeedRows(dbx: DbOrTx, people: ReadonlyArray<{ id: string }>, formName: string, args: NotifyArgs): Promise<void> {
  await dbx
    .insert(notifications)
    .values(people.map((p) => ({
      id: newId("ntf"),
      userId: p.id,
      event: args.event,
      formId: args.formId,
      formName,
      responseId: args.responseId ?? null,
      recipientId: args.recipientId ?? null,
      detail: args.detail ?? null,
    })))
    .onConflictDoUpdate({
      target: [notifications.userId, notifications.formId, notifications.event],
      targetWhere: sql`read_at IS NULL`,
      set: {
        count: sql`${notifications.count} + 1`,
        createdAt: sql`now()`,
        formName: sql`excluded.form_name`,
        responseId: sql`excluded.response_id`,
        recipientId: sql`excluded.recipient_id`,
        detail: sql`excluded.detail`,
      },
    });
}

/** One row as the bell reads it: the sentence's parts and where pressing it goes. */
export type FeedRow = {
  id: string;
  event: NotificationEvent;
  formId: string;
  formName: string;
  count: number;
  /** The recipient who completed, by name or address, while their row still exists. */
  actor: string | null;
  detail: string | null;
  href: string;
  readAt: string | null;
  createdAt: string;
};

type Row = typeof notifications.$inferSelect;

/** Where a row goes: the one response it counts, or the list it is one of. */
export function hrefFor(n: Pick<Row, "event" | "formId" | "responseId" | "count">): string {
  const base = `/forms/${n.formId}`;
  if (n.event === "delivery.failed") return `${base}/destinations`;
  if (n.event === "form.full") return `${base}/build`;
  if (n.event === "form.busy") return `${base}/share`;
  if (n.count === 1 && n.responseId) return `${base}/responses/${n.responseId}`;
  return n.event === "response.spam" ? `${base}/responses?filter=spam` : `${base}/responses`;
}

/** One person's feed, newest first, with each completed recipient's name read live. */
export async function feed(userId: string, limit = 30): Promise<FeedRow[]> {
  const rows = await store.list(db, userId, { limit });
  const ids = [...new Set(rows.map((r) => r.recipientId).filter((x): x is string => x !== null))];
  const who = ids.length
    ? new Map((await db.select({ id: recipients.id, name: recipients.name, email: recipients.email }).from(recipients).where(inArray(recipients.id, ids)))
        .map((r) => [r.id, r.name || r.email]))
    : new Map<string, string | null>();
  return rows.map((r) => ({
    id: r.id,
    event: r.event,
    formId: r.formId,
    formName: r.formName,
    count: r.count,
    actor: (r.recipientId && who.get(r.recipientId)) || null,
    detail: r.detail,
    href: hrefFor(r),
    readAt: r.readAt?.toISOString() ?? null,
    createdAt: r.createdAt.toISOString(),
  }));
}

export const unreadCount = (userId: string) => store.unreadCount(db, userId);
export const markRead = (userId: string, ids?: string[]) => store.markRead(db, userId, ids);
export const clearNotifications = (userId: string, ids?: string[]) => store.clear(db, userId, ids);

/** How long a row is kept, read or not. */
export const NOTIFICATION_RETENTION_DAYS = 90;
export const sweepNotifications = (dbx: DbOrTx, olderThan: Date) => store.sweep(dbx, { olderThan });
