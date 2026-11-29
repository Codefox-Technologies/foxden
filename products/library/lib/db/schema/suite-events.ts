import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";

/** The suite events Library sends, waiting for the delivery lane to post them to Admin (0104, lib/suite-events). */
export const suiteEventOutbox = pgTable(
  "suite_event_outbox",
  {
    id: text("id").primaryKey(),
    event: jsonb("event").$type<SuiteEvent>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    postedAt: timestamp("posted_at", { withTimezone: true }),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
  },
  (t) => [index("suite_event_outbox_pending_idx").on(t.createdAt).where(sql`${t.postedAt} is null`)],
);
