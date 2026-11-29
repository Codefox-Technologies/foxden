import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** The suite's job queue table (packages/shared/src/jobs/outbox.ts), as Cape's and Corsac's. */
export const jobOutbox = pgTable("job_outbox", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(),
  payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
  runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
  status: text("status").notNull().default("pending"), // 'pending' | 'running' | 'done' | 'failed' | 'dead'
  attempts: integer("attempts").notNull().default(0),
  maxAttempts: integer("max_attempts").notNull().default(5),
  idempotencyKey: text("idempotency_key"),
  lastError: text("last_error"),
  lockedAt: timestamp("locked_at", { withTimezone: true }),
  lockedBy: text("locked_by"),
  leaseGeneration: integer("lease_generation").notNull().default(0),
  leaseExpiresAt: timestamp("lease_expires_at", { withTimezone: true }),
  doneAt: timestamp("done_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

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
