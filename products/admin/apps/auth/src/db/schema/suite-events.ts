import { boolean, index, integer, jsonb, pgTable, text, timestamp, unique } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import type { SuiteEvent } from "@codefox/shared/contracts/suite-events.ts";
import { identities } from "./identity";

/**
 * Events hold ids and enum-like facts only. A subscription's secret is encrypted at rest and never read back
 * to a page or a tool.
 */
export const DELIVERY_STATUSES = ["pending", "delivered", "dead"] as const;

export const suiteEvents = pgTable(
  "suite_events",
  {
    id: text("id").primaryKey(),
    product: text("product").notNull(),
    eventId: text("event_id").notNull(),
    type: text("type").notNull(),
    occurredAt: timestamp("occurred_at", { withTimezone: true }).notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    event: jsonb("event").$type<SuiteEvent>().notNull(),
  },
  (t) => [unique("suite_events_product_event_uq").on(t.product, t.eventId), index("suite_events_received_idx").on(t.receivedAt)],
);

export const eventSubscriptions = pgTable("event_subscriptions", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  url: text("url").notNull(),
  secretEncrypted: text("secret_encrypted").notNull(),
  secretVersion: integer("secret_version").notNull(),
  /** Empty means every type. */
  types: text("types").array().notNull().default(sql`'{}'::text[]`),
  enabled: boolean("enabled").notNull().default(true),
  /** A suite product's own subscription, made and changed only by that product's ask; NULL for an operator's. */
  app: text("app"),
  createdBy: text("created_by").references(() => identities.id, { onDelete: "set null" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const eventDeliveries = pgTable(
  "event_deliveries",
  {
    id: text("id").primaryKey(),
    subscriptionId: text("subscription_id")
      .notNull()
      .references(() => eventSubscriptions.id, { onDelete: "cascade" }),
    suiteEventId: text("suite_event_id")
      .notNull()
      .references(() => suiteEvents.id, { onDelete: "cascade" }),
    status: text("status", { enum: DELIVERY_STATUSES }).notNull().default("pending"),
    attempts: integer("attempts").notNull().default(0),
    nextAttemptAt: timestamp("next_attempt_at", { withTimezone: true }).notNull().defaultNow(),
    lastStatus: integer("last_status"),
    lastError: text("last_error"),
    deliveredAt: timestamp("delivered_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique("event_deliveries_pair_uq").on(t.subscriptionId, t.suiteEventId),
    index("event_deliveries_sub_idx").on(t.subscriptionId, t.createdAt),
  ],
);
