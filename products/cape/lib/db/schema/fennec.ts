import { boolean, index, integer, jsonb, pgTable, primaryKey, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

/** No row is off. */
export const fennecLinks = pgTable("fennec_links", {
  clientId: text("client_id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  enabled: boolean("enabled").notNull().default(false),
  orgId: text("org_id").notNull(),
  /** Only calls that ended after this are sent, never the client's history. */
  enabledAt: timestamp("enabled_at", { withTimezone: true }),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  testedAt: timestamp("tested_at", { withTimezone: true }),
  testOk: boolean("test_ok"),
  testDetail: text("test_detail"),
});

export type FennecEventType = "call.completed" | "call.analyzed" | "call.deleted";
export type FennecDeliveryState = "pending" | "delivered" | "dead";

/** One `call.completed` per interaction. */
export const fennecDeliveries = pgTable("fennec_deliveries", {
  id: text("id").primaryKey(), // fdl_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  eventType: text("event_type").$type<FennecEventType>().notNull(),
  eventId: text("event_id").notNull(),
  idempotencyKey: text("idempotency_key").notNull().unique(),
  trigger: text("trigger").$type<"wrap-up" | "unanswered" | "missed" | "no-wrap-up">(),
  /** The built event; personal data, cleared with the call's. */
  body: jsonb("body").$type<Record<string, unknown>>(),
  state: text("state").$type<FennecDeliveryState>().notNull().default("pending"),
  attempts: integer("attempts").notNull().default(0),
  lastCode: text("last_code"),
  jobId: text("job_id"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  attemptedAt: timestamp("attempted_at", { withTimezone: true }),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  deadAt: timestamp("dead_at", { withTimezone: true }),
}, t => [uniqueIndex("fennec_deliveries_one_completed").on(t.interactionId).where(sql`event_type = 'call.completed'`),
  index("fennec_deliveries_client_idx").on(t.clientId, t.createdAt), index("fennec_deliveries_interaction_idx").on(t.interactionId)]);

/** One of Cape's own do-not-call entries and whether Fennec has taken it. No row: not told yet. */
export const fennecRefusals = pgTable("fennec_refusals", {
  entryId: text("entry_id").primaryKey(), // sup_
  toldAt: timestamp("told_at", { withTimezone: true }),
  attempts: integer("attempts").notNull().default(0),
  lastCode: text("last_code"),
  tryAfter: timestamp("try_after", { withTimezone: true }),
});

import type { ContactRecord } from "@codefox/shared/contracts/contact-lookup.ts";

export interface FennecContact { contactId: string; name: string; company: string | null; /** Fennec's company id; absent on a row cached before it was sent. */ companyId?: string | null; url: string; ownerEmail: string | null; doNotCall: boolean;
  /** The record to open (lead, opportunity or contact); absent on a row cached before Fennec sent it. */ record?: ContactRecord | null }

/** Fresh for 24 h; deleted with the calls. */
export const contactMatches = pgTable("contact_matches", {
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  e164: text("e164").notNull(),
  matches: jsonb("matches").$type<FennecContact[]>().notNull().default([]),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.clientId, t.e164] })]);
