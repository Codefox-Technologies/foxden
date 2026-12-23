/**
 * Library's inbox, on the suite's one. A notice is written as it reads, and access is checked where it is
 * told (`notify`), never at reading: a notice once told stays visible. Each is kept
 * `LIBRARY_INBOX_RETENTION_DAYS`.
 */
import { createInbox, type NoticeMail } from "@codefox/shared/notifications/inbox.ts";
import { drizzleRunner } from "@codefox/shared/notifications/inbox-drizzle.ts";
import { inboxRoutes } from "@codefox/shared/notifications/inbox-http.ts";
import { ON_OFF, type NoticeExtra } from "@codefox/shared/notifications/email.ts";
import { and, eq, inArray, isNull } from "drizzle-orm";
import { routeUser } from "@/lib/auth/require";
import { isSameOrigin } from "@/lib/auth/request-guard";
import { email as mailConfig, togetherSettings } from "@/lib/config/env";
import { getDb, type DbOrTx } from "@/lib/db/client";
import { inboxNotices, users, type WaitingEvery } from "@/lib/db/schema";
import { enqueueDelivery } from "@/lib/outbox/jobs";
import { WAITING_EVERY } from "./defaults";
import { noticeSettingsOf, setNoticeSettings } from "./settings";
import { TOPIC_SPECS } from "./topics";
import { WAITING_EVERY_WORDS } from "./words";

/** One notice mail through the delivery lane, for each person who chose "at once": told once per notice, however often it is asked. */
async function deliver(dbx: DbOrTx, mails: NoticeMail[]): Promise<void> {
  if (!mailConfig()) return;
  for (const { userId, notice } of mails) {
    await enqueueDelivery(
      dbx,
      "library.deliver.email.notice",
      { userId, title: notice.title, body: notice.body, href: notice.href, at: notice.createdAt },
      { idempotencyKey: `notice:${userId}:${notice.id}` },
    );
  }
}

/**
 * The inbox over a connection or transaction of Library's: a notice and the job that mails it are written together,
 * in the same transaction as the event they report.
 */
export const inboxOn = (dbx: DbOrTx) => createInbox({ topics: TOPIC_SPECS, mail: mailConfig() !== null, deliver: (_conn, mails) => deliver(dbx, mails), extras: extrasOn(dbx) });

/** What a person sets about being told apart from the topics (`./settings.ts`), beside them wherever they choose. */
const extrasOn = (dbx: DbOrTx) => {
  const personOf = async (id: string) => (await dbx.select({ id: users.id, organisationId: users.organisationId }).from(users).where(eq(users.id, id)))[0];
  return {
    async read(userId: string): Promise<NoticeExtra[]> {
      const person = await personOf(userId);
      if (!person) return [];
      const { waitingEvery, watchOwn } = await noticeSettingsOf(dbx, person);
      return [
        { id: "waiting", label: "Summary of what waits for your review", hint: "Suggestions and suggested pages, sent only when something waits.", value: waitingEvery, options: WAITING_EVERY.map((value) => ({ value, label: WAITING_EVERY_WORDS[value] })) },
        { id: "watch-own", label: "Watch the pages you create or edit", hint: "You are told when someone else changes them. The bell on a page or a space watches it, or stops.", value: watchOwn ? "on" : "off", options: ON_OFF },
      ];
    },
    async write(userId: string, change: Record<string, string>): Promise<void> {
      const person = await personOf(userId);
      if (!person) return;
      await setNoticeSettings(dbx, person, {
        ...(change.waiting ? { waitingEvery: change.waiting as WaitingEvery } : {}),
        ...(change["watch-own"] ? { watchOwn: change["watch-own"] === "on" } : {}),
      });
    },
  };
};

export const connOf = (dbx: DbOrTx) => drizzleRunner(dbx as never);

export const notificationRoutes = () => {
  const db = getDb();
  return inboxRoutes({
    inbox: inboxOn(db),
    conn: () => connOf(db),
    me: async () => (await routeUser())?.id ?? null,
    guard: isSameOrigin,
  });
};

/**
 * For everyone they reached: what a decision answers stops waiting on the people it was told to. Answers
 * how many.
 */
export async function readByGroupKey(dbx: DbOrTx, groupKeys: readonly string[]): Promise<number> {
  if (!groupKeys.length) return 0;
  const rows = await dbx
    .select({ id: inboxNotices.id, userId: inboxNotices.userId })
    .from(inboxNotices)
    .where(and(inArray(inboxNotices.groupKey, [...groupKeys]), isNull(inboxNotices.readAt)));
  const inbox = inboxOn(dbx);
  const byPerson = new Map<string, string[]>();
  for (const r of rows) byPerson.set(r.userId, [...(byPerson.get(r.userId) ?? []), r.id]);
  let read = 0;
  for (const [userId, ids] of byPerson) read += await inbox.markRead(connOf(dbx), userId, ids);
  return read;
}

/** Drops every notice older than the install's retention. The delivery lane runs it hourly (lib/outbox/handlers/notices.ts). */
export async function sweepNotices(dbx: DbOrTx, now = new Date()): Promise<number> {
  return inboxOn(dbx).sweep(connOf(dbx), new Date(now.getTime() - togetherSettings().inboxRetentionDays * 86_400_000));
}
