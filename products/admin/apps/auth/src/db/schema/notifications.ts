import { pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The last state each watched thing was seen in, so a notice is written on the change and never on every look.
 * The bell's notices are in the suite inbox's tables, reached through `@codefox/shared/notifications/inbox.ts`
 * and never through Drizzle.
 */
export const notificationWatch = pgTable("notification_watch", {
  /** `health:<app>`, `ai:<app>`, `delivery:<subscription id>`. */
  key: text("key").primaryKey(),
  state: text("state").notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
});
