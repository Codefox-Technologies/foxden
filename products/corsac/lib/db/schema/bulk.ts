import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/**
 * One bulk send (migration 0030): a template going out to many people, a
 * separate document per row. Sent and completed counts are derived from the
 * documents carrying this batch's id; only what never became a document (a
 * failed row) is stored here.
 */
export const bulkBatches = pgTable(
  "bulk_batches",
  {
    id: text("id").primaryKey(),
    templateId: text("template_id").notNull(),
    title: text("title").notNull(),
    createdBy: text("created_by").references(() => users.id),
    totalCount: integer("total_count").notNull(),
    failedCount: integer("failed_count").notNull().default(0),
    failures: jsonb("failures").$type<{ row: number; error: string }[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("bulk_batches_created_by_idx").on(t.createdBy)],
);
