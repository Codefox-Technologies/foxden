import { index, integer, jsonb, pgTable, primaryKey, smallint, text, timestamp } from "drizzle-orm/pg-core";
import type { OutcomeSetDefinition, RetryRule } from "@/lib/campaigns/types";

/** Built-ins have no tenant. */
export const outcomeSets = pgTable("outcome_sets", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id"),
  builtinKey: text("builtin_key"), // 'outbound-p2' | 'provisional-m1'
  name: text("name").notNull(),
  direction: text("direction").notNull(), // 'inbound' | 'outbound'
  version: integer("version").notNull().default(1),
  definition: jsonb("definition").$type<OutcomeSetDefinition>().notNull(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  archivedBy: text("archived_by"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
});

/** Append-only. */
export const outcomeSetVersions = pgTable("outcome_set_versions", {
  setId: text("set_id").notNull(),
  version: integer("version").notNull(),
  name: text("name").notNull(),
  definition: jsonb("definition").$type<OutcomeSetDefinition>().notNull(),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, t => [primaryKey({ columns: [t.setId, t.version] })]);

export const campaigns = pgTable("campaigns", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  name: text("name").notNull(),
  state: text("state").notNull().default("draft"), // 'draft' | 'active' | 'paused' | 'archived'
  purpose: text("purpose").notNull(), // 'reply' | 'service' | 'sales'
  numberId: text("number_id"),
  windowProfile: text("window_profile").notNull().default("line-hours"), // 'line-hours' | 'za-cpa'
  ringSeconds: smallint("ring_seconds").notNull().default(25),
  outcomeSetId: text("outcome_set_id").notNull(),
  retryRules: jsonb("retry_rules").$type<RetryRule[]>().notNull().default([]),
  capLifetime: smallint("cap_lifetime").notNull().default(6),
  capDaily: smallint("cap_daily").notNull().default(2),
  capRolling24h: smallint("cap_rolling_24h").notNull().default(2),
  dialMode: text("dial_mode").notNull().default("preview"), // 'preview' | 'power'
  powerGapSeconds: smallint("power_gap_seconds").notNull().default(5),
  version: integer("version").notNull().default(1),
  createdBy: text("created_by").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  updatedBy: text("updated_by").notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  activatedAt: timestamp("activated_at", { withTimezone: true }),
  archivedBy: text("archived_by"),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
}, t => [index("campaigns_tenant_idx").on(t.tenantId, t.createdAt)]);

export const powerRuns = pgTable("power_runs", {
  id: text("id").primaryKey(),
  tenantId: text("tenant_id").notNull(),
  userId: text("user_id").notNull(),
  agentSessionId: text("agent_session_id").notNull(),
  campaignId: text("campaign_id").notNull(),
  state: text("state").notNull().default("running"), // 'running' | 'paused' | 'stopped'
  reason: text("reason"),
  calls: integer("calls").notNull().default(0),
  lastAttemptId: text("last_attempt_id"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});
