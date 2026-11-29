import {
  boolean,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core";
import { users } from "./auth";
import { documents } from "./documents";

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

/**
 * Idempotency-Key replay store for /api/v1 mutations. A row with status 0
 * and body {} is the in-flight claim sentinel; only 2xx responses persist.
 */
export const apiIdempotency = pgTable("api_idempotency", {
  key: text("key").primaryKey(),
  requestSha256: text("request_sha256").notNull(),
  status: integer("status").notNull(),
  body: jsonb("body").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const webhooks = pgTable("webhooks", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  secret: text("secret").notNull(),
  events: jsonb("events").$type<string[]>().notNull(),
  enabled: boolean("enabled").notNull().default(true),
  /** Who registered it (0023). NULL for pre-0023 rows — unreachable via v1. */
  createdBy: text("created_by").references(() => users.id),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const webhookDeliveries = pgTable(
  "webhook_deliveries",
  {
    id: text("id").primaryKey(),
    webhookId: text("webhook_id").notNull().references(() => webhooks.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    attempt: integer("attempt").notNull().default(1),
    statusCode: integer("status_code"),
    responseSnippet: text("response_snippet"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("webhook_deliveries_webhook_idx").on(t.webhookId)],
);

/** Bounce suppression list fed by provider webhooks; email is always lowercased. */
export const emailBounces = pgTable("email_bounces", {
  email: text("email").primaryKey(),
  bounceType: text("bounce_type"),
  lastBounceAt: timestamp("last_bounce_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * In-app notification feed (migration 0020). One row per (recipient user,
 * lifecycle event); the fan-out — owner + active admins — is computed at write
 * time, so a read is a plain keyset scan of one user's rows. `documentTitle`
 * and `actorName` are snapshots so the row survives a later rename/tombstone;
 * `documentId` is nulled if the document is ever hard-deleted (ON DELETE SET
 * NULL). Partial index `notifications_unread_idx` backs the unread badge.
 */
export const notifications = pgTable(
  "notifications",
  {
    id: text("id").primaryKey(),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    event: text("event").notNull(),
    documentId: text("document_id").references(() => documents.id, { onDelete: "set null" }),
    documentTitle: text("document_title").notNull(),
    actorName: text("actor_name"),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("notifications_user_idx").on(t.userId, t.createdAt.desc())],
);

/**
 * Each person's notification choices, per topic (migration 0040): whether the
 * topic reaches their in-app feed, and whether it is emailed (`now` or `off`).
 * One row per person per topic they have changed; a topic with no row is its
 * default in lib/notifications/topics.ts. Read and written through the suite's
 * preference store (`@codefox/shared/notifications/preferences`).
 */
export const notificationPreferences = pgTable(
  "notification_preferences",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    topic: text("topic").notNull(),
    inbox: boolean("inbox").notNull().default(true),
    emailWhen: text("email_when").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.topic] })],
);

/**
 * AI calls per person per UTC day (migration 0036), the playground's daily cap
 * (lib/ai/usage.ts). Written only while PLAYGROUND_MODE=on.
 */
export const aiDailyUsage = pgTable(
  "ai_daily_usage",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(), // YYYY-MM-DD, UTC
    calls: integer("calls").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day] })],
);

/**
 * Uploads and sends per person per UTC day (migration 0038), the playground's
 * other two daily caps (lib/playground-usage.ts). Written only while
 * PLAYGROUND_MODE=on.
 */
export const playgroundDailyUsage = pgTable(
  "playground_daily_usage",
  {
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    day: date("day", { mode: "string" }).notNull(), // YYYY-MM-DD, UTC
    kind: text("kind").$type<"uploads" | "sends">().notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.day, t.kind] })],
);
