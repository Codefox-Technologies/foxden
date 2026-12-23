import { jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** The suite's job queue table (packages/shared/src/jobs/outbox.ts), as Cape's and Corsac's. */
export { jobOutbox } from "@codefox/shared/db/chassis-schema.ts";

/** Append-only (a trigger in 0001): purges, releases, permission changes, AI-session reverts. */
export const audit = pgTable("audit", {
  id: text("id").primaryKey(),
  organisationId: text("organisation_id").notNull(),
  actorId: text("actor_id"),
  action: text("action").notNull(),
  subjectKind: text("subject_kind").notNull(),
  subjectId: text("subject_id").notNull(),
  reason: text("reason"),
  detail: jsonb("detail").$type<Record<string, unknown>>().notNull().default({}),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
