import { boolean, index, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { identities } from "./identity";

/**
 * The console's bell (migration 0043; `modules/notifications/`).
 *
 * `notifications` is one person's feed, bound to the suite's store
 * (`@codefox/shared/notifications/store.ts`). The property is `userId` because that is the name the shared store and
 * its schema parity check read; the column is `identity_id`, Admin's word. Each row is a snapshot written for one
 * reader: the sentence and the console page it opens, never a secret, a token or a URL somebody else supplied.
 *
 * `notification_preferences` is a person's choice per topic (`@codefox/shared/notifications/preferences.ts`), one row
 * per topic they changed. Admin sends no notification mail, so `email_when` stays `off`; the column is the shared
 * store's shape.
 *
 * `notification_watch` is the last state each watched thing was seen in (a product's setup, a product's AI
 * readiness, an event subscription's deliveries), so a notice is written on the change and never on every look.
 */
export const notifications = pgTable(
  "notifications",
  {
    /** `ntf_…` */
    id: text("id").primaryKey(),
    userId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    /** A topic id from `modules/notifications/topics.ts`. */
    topic: text("topic").notNull(),
    /** What happened, e.g. `invitation.accepted`, `product.unreachable`. */
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    body: text("body"),
    /** A console path (`/people/idn_…`), never an absolute URL. */
    href: text("href"),
    actorName: text("actor_name"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("notifications_identity_idx").on(t.userId, t.createdAt.desc()),
    index("notifications_unread_idx").on(t.userId).where(sql`read_at IS NULL`),
    index("notifications_created_idx").on(t.createdAt),
  ],
);

export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("identity_id")
      .notNull()
      .references(() => identities.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull().default(true),
    emailWhen: text("email_when").notNull().default("off"),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topic] })],
);

export const notificationWatch = pgTable("notification_watch", {
  /** `health:<app>`, `ai:<app>`, `delivery:<subscription id>`. */
  key: text("key").primaryKey(),
  state: text("state").notNull(),
  changedAt: timestamp("changed_at", { withTimezone: true }).notNull().defaultNow(),
});
