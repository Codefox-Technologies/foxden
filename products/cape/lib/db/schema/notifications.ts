import { sql } from "drizzle-orm";
import { boolean, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";

export type NotificationKind = "voicemail" | "missed" | "callback_due" | "team_callback_due" | "callback_given" | "alert"
  | "list_ready" | "list_failed" | "power_paused" | "taken_offline"; // 0093

/** The bell's per-person feed (0090, CC-31): written by `lib/notifications/notify.ts`, read by `lib/notifications/feed.ts`. */
export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(), // ntf_
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  kind: text("kind").notNull().$type<NotificationKind>(),
  /** What one unread row stands for within its kind: the alert's kind, the giver of callbacks, the list, the power run's
   * reason, the lead who took her offline; '' otherwise. */
  subject: text("subject").notNull().default(""),
  count: integer("count").notNull().default(1),
  actorName: text("actor_name"),
  /** An alert's words, as `describeAlert` says them when it is raised; a call list's name. */
  title: text("title"),
  detail: text("detail"),
  tone: text("tone").$type<"urgent" | "warning" | "info">(),
  interactionId: text("interaction_id"),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
}, t => [
  index("notifications_user_idx").on(t.userId, t.createdAt.desc()),
  uniqueIndex("notifications_unread_uq").on(t.userId, t.kind, t.subject).where(sql`read_at IS NULL`),
]);

/** The person's own choices per topic (0092): one row per topic they changed; no row is the topic's default.
 *  Read and written through the suite's preference store (lib/notifications/topics.ts). */
export const notificationPreferences = pgTable("notification_preferences", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  topic: text("topic").notNull(),
  inbox: boolean("inbox").notNull().default(true),
  emailWhen: text("email_when").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.userId, t.topic] })]);
