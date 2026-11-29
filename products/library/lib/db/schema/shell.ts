import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// Migrations 0004 and 0009 are normative; these mirror their columns.

/** A person's favourite pages. Read only through a join to a page they can read. */
export const favourites = pgTable(
  "favourites",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    pageId: text("page_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.pageId] })],
);

/** A person's last visit to each page: recents is the newest few, and `seenVersion` what they were shown (0009). */
export const pageVisits = pgTable(
  "page_visits",
  {
    organisationId: text("organisation_id").notNull(),
    userId: text("user_id").notNull(),
    pageId: text("page_id").notNull(),
    visitedAt: timestamp("visited_at", { withTimezone: true }).notNull().defaultNow(),
    seenVersion: integer("seen_version"),
  },
  (t) => [primaryKey({ columns: [t.userId, t.pageId] })],
);

/** A one-time set-your-password link; `id` is the token's digest, never the token. */
export const passwordLinks = pgTable("password_links", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  userId: text("user_id").notNull(),
  createdBy: text("created_by"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
