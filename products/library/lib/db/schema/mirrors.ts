import { pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";

// Migration 0012 is normative; these mirror its columns (§5.7, mirrored spaces).

/** What one mirrored space follows, and how far it has got. `credential` and `webhookSecret` are secretboxes. */
export const mirrors = pgTable("mirrors", {
  spaceId: text("space_id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  repository: text("repository").notNull(),
  branch: text("branch").notNull(),
  paths: text("paths").array().notNull(),
  credential: text("credential"),
  webhookSecret: text("webhook_secret").notNull(),
  readersChosenBy: text("readers_chosen_by"),
  readersChosenAt: timestamp("readers_chosen_at", { withTimezone: true }),
  lastCommit: text("last_commit"),
  lastRunAt: timestamp("last_run_at", { withTimezone: true }),
  lastError: text("last_error"),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

/** Each file the mirror holds at its last commit, and the page it is. */
export const mirrorFiles = pgTable(
  "mirror_files",
  {
    organisationId: text("organisation_id").notNull(),
    spaceId: text("space_id").notNull(),
    path: text("path").notNull(),
    pageId: text("page_id").notNull(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.path] })],
);

/** Every webhook delivery taken, so a replayed one is refused. */
export const mirrorDeliveries = pgTable("mirror_deliveries", {
  deliveryId: text("delivery_id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  spaceId: text("space_id").notNull(),
  receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
});
