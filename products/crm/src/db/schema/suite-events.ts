import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/**
 * The suite event feed's outbox (migration 0219): one row per event, written
 * in the same transaction as the thing that happened and flushed to Admin by
 * `worker/suite-events-producer.ts`.
 */
export const suiteEventOutbox = pgTable(
  "suite_event_outbox",
  {
    id: text("id").primaryKey(),
    event: jsonb("event").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("suite_event_outbox_pending_idx").on(t.createdAt).where(sql`${t.postedAt} IS NULL`)],
);
