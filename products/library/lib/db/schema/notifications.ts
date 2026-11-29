import { boolean, date, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

/**
 * Notifications (design §9, 0024_visits): the inbox, one row per thing a person is told
 * (kept once per `dedupe_key`), and each person's choices per topic. 0030 says what an entry is about;
 * 0033 what it still owes the digest, and every topic's choices.
 * Mirrors 0024's, 0030's and 0033's columns
 * (lib/db/schema.int.test.ts holds the two together); its constraints live there only.
 */

/** What a person chooses about, one row each (lib/notifications/topics.ts). */
export type NotificationTopic = "mention" | "reply" | "proposal" | "watch" | "clash" | "share" | "credential" | "room";

export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  userId: text("user_id").notNull(),
  kind: text("kind").notNull(),
  title: text("title").notNull(),
  body: text("body"),
  href: text("href").notNull(),
  /** Who did it, drawn as their face. */
  actorName: text("actor_name"),
  /** What it is about, beside its time (a room's name). */
  context: text("context"),
  roomId: text("room_id"),
  visitId: text("visit_id"),
  questionId: text("question_id"),
  /** The page it is about, if any (0030): the inbox hides it once its person cannot read the page. */
  pageId: text("page_id"),
  /** The share it reached its person through, if any (0030): hidden once the share is not live. */
  shareId: text("share_id"),
  /** The thread, comment or proposal it is about, if any (0030). */
  subject: text("subject"),
  dedupeKey: text("dedupe_key").notNull(),
  /** False for an entry kept only for the digest: its person wants the topic by digest, not in the inbox (0033). */
  inInbox: boolean("in_inbox").notNull().default(true),
  /** `digest` while it waits for its person's next digest, `mailed` once one carried it (0033). */
  emailState: text("email_state").$type<"digest" | "mailed">(),
  /** The local date of the digest that carries it. */
  digestOn: date("digest_on"),
  /** A coalesced entry's tally (a watched page's who and how many), rewritten with it. */
  detail: jsonb("detail").$type<Record<string, unknown>>(),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const notificationChoices = pgTable(
  "notification_choices",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    topic: text("topic").notNull().$type<NotificationTopic>(),
    inbox: boolean("inbox").notNull().default(true),
    emailWhen: text("email_when").notNull().default("now").$type<"now" | "digest" | "off">(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.organisationId, t.userId, t.topic] })],
);
