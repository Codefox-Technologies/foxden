import { sql } from "drizzle-orm";
import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";

/**
 * Cape's outbox for the suite event feed (0091): written in the engine decision that records what it reports
 * (lib/suite-events/emit.ts), flushed to Codefox Admin's `/api/events` by the engine's pass
 * (lib/suite-events/producer.ts), posted rows pruned after a day.
 */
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
