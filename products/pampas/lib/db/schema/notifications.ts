import { boolean, index, integer, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { users } from "./auth";
import { forms } from "./forms";
import { recipients } from "./recipients";
import { responses } from "./responses";

/** The admin shell's in-app feed (migration 0017, lib/notifications/service.ts). */
export const notifications = pgTable("notifications", {
  id: text("id").primaryKey(),
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  event: text("event").notNull().$type<NotificationEvent>(),
  formId: text("form_id").notNull().references(() => forms.id, { onDelete: "cascade" }),
  formName: text("form_name").notNull(),
  responseId: text("response_id").references(() => responses.id, { onDelete: "set null" }),
  recipientId: text("recipient_id").references(() => recipients.id, { onDelete: "set null" }),
  detail: text("detail"),
  count: integer("count").notNull().default(1),
  readAt: timestamp("read_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [
  index("notifications_user_idx").on(t.userId, t.createdAt.desc()),
  uniqueIndex("notifications_unread_uq").on(t.userId, t.formId, t.event).where(sql`read_at IS NULL`),
  index("notifications_created_idx").on(t.createdAt),
]);

/**
 * `form.full`: the submit that took the form to its response limit, so it stopped taking responses.
 * `form.busy`: the submit that crossed the hourly soft ceiling, so the form now asks for a captcha.
 */
export type NotificationEvent = "response.submitted" | "response.spam" | "recipient.completed" | "delivery.failed" | "form.full" | "form.busy";

/**
 * Each person's notification choices, one row per topic they have changed (migration 0018,
 * lib/notifications/topics.ts, over the suite's `createPreferenceStore`). A topic with no row is its default.
 */
export const notificationPreferences = pgTable("notification_preferences", {
  userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
  topic: text("topic").notNull(),
  inbox: boolean("inbox").notNull().default(true),
  emailWhen: text("email_when").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
}, (t) => [primaryKey({ columns: [t.userId, t.topic] })]);
