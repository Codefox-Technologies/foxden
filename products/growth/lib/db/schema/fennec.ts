import { pgTable, smallint, text, timestamp } from "drizzle-orm/pg-core";

export const fennecLink = pgTable("fennec_link", {
  id: smallint("id").primaryKey().default(1),
  linkedSince: timestamp("linked_since", { withTimezone: true }),
  cursor: text("cursor"),
  firstReadAt: timestamp("first_read_at", { withTimezone: true }),
  fullCursor: text("full_cursor"),
  fullStartedAt: timestamp("full_started_at", { withTimezone: true }),
  fullDoneAt: timestamp("full_done_at", { withTimezone: true }),
  freshAt: timestamp("fresh_at", { withTimezone: true }),
  answeredAt: timestamp("answered_at", { withTimezone: true }),
  horizon: timestamp("horizon", { withTimezone: true }),
  error: text("error"),
  errorAt: timestamp("error_at", { withTimezone: true }),
  companiesCursor: text("companies_cursor"),
  companiesReadAt: timestamp("companies_read_at", { withTimezone: true }),
  /** Null between full reads. */
  companiesFullCursor: text("companies_full_cursor"),
  companiesFullStartedAt: timestamp("companies_full_started_at", { withTimezone: true }),
  /** Null while they go through. */
  scoresRefusedSince: timestamp("scores_refused_since", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
