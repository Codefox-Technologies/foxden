import { boolean, date, index, integer, jsonb, pgTable, primaryKey, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

export { apiIdempotency, jobOutbox } from "@codefox/shared/db/chassis-schema.ts";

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
