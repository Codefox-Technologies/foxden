import { integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { users } from "./auth";

/** One row. */
export const providerAccounts = pgTable("provider_accounts", {
  id: text("id").primaryKey().default("provider"),
  driver: text("driver").$type<"telnyx">().notNull(),
  apiKeyBox: text("api_key_box").notNull(),
  apiKeyHint: text("api_key_hint").notNull(),
  publicKey: text("public_key").notNull(),
  accountSid: text("account_sid").notNull(),
  texmlAppId: text("texml_app_id"),
  connectionId: text("connection_id"),
  outboundProfileId: text("outbound_profile_id"),
  configGeneration: integer("config_generation").notNull().default(1),
  boundGeneration: integer("bound_generation"),
  boundAt: timestamp("bound_at", { withTimezone: true }),
  verifiedAt: timestamp("verified_at", { withTimezone: true }).notNull(),
  updatedBy: text("updated_by").notNull().references(() => users.id, { onDelete: "restrict" }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const numberOrders = pgTable("number_orders", {
  id: text("id").primaryKey(), // nor_
  providerOrderId: text("provider_order_id").notNull().unique(),
  e164: text("e164").notNull(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  state: text("state").$type<"pending" | "active" | "requirements_needed" | "failed">().notNull().default("pending"),
  detail: text("detail"),
  upfrontCost: text("upfront_cost").notNull(),
  monthlyCost: text("monthly_cost").notNull(),
  currency: text("currency").notNull(),
  numberId: text("number_id"),
  orderedBy: text("ordered_by").notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

export const providerSelection = pgTable("provider_selection", {
  id: text("id").primaryKey().default("default"),
  driver: text("driver").$type<"twilio" | "telnyx">(),
  previousDriver: text("previous_driver").$type<"twilio" | "telnyx">(),
  switchingSince: timestamp("switching_since", { withTimezone: true }),
});
