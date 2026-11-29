import { index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const jobOutbox = pgTable(
  "job_outbox",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),
    runAt: timestamp("run_at", { withTimezone: true }).notNull().defaultNow(),
    status: text("status").notNull().default("pending"), // 'pending' | 'running' | 'done' | 'failed' | 'dead'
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
  },
  (t) => [
    index("job_outbox_poll_idx").on(t.status, t.runAt),
    index("job_outbox_running_lease_idx").on(t.leaseExpiresAt),
  ],
);

export const instanceSettings = pgTable("instance_settings", {
  id: text("id").primaryKey().default("default"),
  orgName: text("org_name"),
  operatorContact: text("operator_contact"),
  /** 0099: the Telnyx outbound profile's bounds, set in Settings → Calling; null = Cape's defaults (`lib/outbound/provider-profile.ts`). */
  telnyxProfile: jsonb("telnyx_profile"),
  /** 0101: the TwiML Bin URL Settings → Provider sets as each Twilio number's voice fallback (`lib/provider/twilio/fallback.ts`). */
  twilioFallbackUrl: text("twilio_fallback_url"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});
