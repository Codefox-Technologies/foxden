import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Mirrors 0009's `job_outbox`: the suite's shared outbox takes a Drizzle table. */
export const jobOutbox = pgTable("job_outbox", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  queue: text("queue").notNull().default("default"),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
  status: text("status").notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  idempotencyKey: text("idempotency_key").unique(),
  lastError: text("last_error"),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  lockedBy: text("locked_by"),
  leaseGeneration: integer("lease_generation").notNull().default(0),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});
