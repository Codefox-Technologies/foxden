import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";

/**
 * Corsac's outbox for the suite event feed (migration 0036).
 *
 * A row is written in the SAME transaction as the thing it reports
 * (`lib/suite-events/emit.ts`); the worker flushes unposted rows to Admin's
 * `/api/events` (`lib/suite-events/producer.ts`) and stamps `postedAt`. A batch
 * push, not a leased job, so it is its own small table rather than a
 * `job_outbox` kind. Posted rows are pruned after a day.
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
  (t) => [
    index("suite_event_outbox_pending_idx")
      .on(t.createdAt)
      .where(sql`${t.postedAt} is null`),
  ],
);
