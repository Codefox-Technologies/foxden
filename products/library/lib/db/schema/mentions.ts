import { integer, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import type { MentionOutcome } from "./comments";

/**
 * Who was told about which version, one row per version and person it added a mention of. Mirrors 0038's
 * columns; the constraints live in the SQL.
 */
export const textMentions = pgTable(
  "text_mentions",
  {
    organisationId: text("organisation_id").notNull(),
    pageId: text("page_id").notNull(),
    versionId: text("version_id").notNull(),
    version: integer("version").notNull(),
    userId: text("user_id").notNull(),
    outcome: text("outcome").notNull().$type<MentionOutcome>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.versionId, t.userId] })],
);
