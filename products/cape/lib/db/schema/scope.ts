import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import type { DriverId } from "@/lib/driver/types";

/**
 * A tenant is one call centre; a client is one of that tenant's own customers. Two clients may hold the same customer phone number, so a query
 * that forgets the client returns another client's calls.
 */
export const tenants = pgTable("tenants", {
  id: text("id").primaryKey(), // tnt_
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  missedOfferLimit: integer("missed_offer_limit").notNull().default(2),
  /** 0080: the longest voicemail a caller can leave, in seconds; 30–600, default 120. */
  voicemailMaxSeconds: integer("voicemail_max_seconds").notNull().default(120),
  wrapupSeconds: integer("wrapup_seconds").notNull().default(300),
});

export const clients = pgTable(
  "clients",
  {
    id: text("id").primaryKey(), // cli_
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** `always` tells the agent whenever a lead listens; `silent-listen-allowed` needs the written confirmation below. */
    monitoringNotice: text("monitoring_notice").$type<"always" | "silent-listen-allowed">().notNull().default("always"),
    monitoringDisclosureConfirmedBy: text("monitoring_disclosure_confirmed_by"),
    monitoringDisclosureConfirmedAt: timestamp("monitoring_disclosure_confirmed_at", { withTimezone: true }),
    monitoringDisclosureText: text("monitoring_disclosure_text"),
  },
  (t) => [index("clients_tenant_idx").on(t.tenantId)],
);

/**
 * The inbound number → client mapping. A call to a number that is not here attributes to no client and its observations are quarantined, never
 * guessed into the nearest tenant.
 */
export const numbers = pgTable(
  "numbers",
  {
    id: text("id").primaryKey(),
    e164: text("e164").notNull().unique(),
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    clientId: text("client_id").notNull().references(() => clients.id, { onDelete: "restrict" }),
    label: text("label").notNull(),
    greeting: text("greeting"),
    closedMessage: text("closed_message"),
    noAgentsMessage: text("no_agents_message"),
    timeoutMessage: text("timeout_message"),
    menuTemplate: text("menu_template").notNull().default("straight-to-queue"),
    menuSettings: jsonb("menu_settings").$type<Record<string, unknown>>().notNull().default({}),
    recordCalls: boolean("record_calls").notNull().default(true),
    aiEnabled: boolean("ai_enabled").notNull().default(true),
    callerIntro: boolean("caller_intro").notNull().default(false),
    /** The voice driver this number belongs to; must equal the instance's (`lib/admin/numbers.ts`). */
    driver: text("driver").$type<DriverId>().notNull().default("twilio"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("numbers_client_idx").on(t.clientId)],
);

/**
 * One agent, one login, one device; not a media session (`med_`). `generation` is bumped on every claim of authority, and the executor refuses a
 * command whose generation is not the agent's current one, except for the destructive cleanup that must run after a session is gone.
 */
export const agentSessions = pgTable(
  "agent_sessions",
  {
    id: text("id").primaryKey(), // ses_
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    userId: text("user_id").notNull().references(() => users.id, { onDelete: "cascade" }),
    generation: integer("generation").notNull(),
    state: text("state").notNull().default("active"), // 'active' | 'ended'
    userAgent: text("user_agent"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    lastHeartbeatAt: timestamp("last_heartbeat_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** A lead's forced offline, queued while the agent was busy. All three or none. */
    pendingOfflineAt: timestamp("pending_offline_at", { withTimezone: true }),
    pendingOfflineReason: text("pending_offline_reason"),
    pendingOfflineBy: text("pending_offline_by").references(() => users.id, { onDelete: "restrict" }),
    /** Why an ended session ended, when a lead forced it offline. Both or none; only on an ended session. */
    forcedOfflineReason: text("forced_offline_reason"),
    forcedOfflineBy: text("forced_offline_by").references(() => users.id, { onDelete: "restrict" }),
    /** Genuine misses in a row, and Away (missed calls) once they reach the tenant's limit. Both away columns or neither. */
    consecutiveMisses: integer("consecutive_misses").notNull().default(0),
    awayReason: text("away_reason"), // 'missed-offers'
    awaySince: timestamp("away_since", { withTimezone: true }),
  },
  (t) => [
    index("agent_sessions_user_idx").on(t.userId, t.state),
    // One live authority per agent: a second tab bumps the generation and ends the previous row in the same transaction.
    uniqueIndex("agent_sessions_one_active_idx")
      .on(t.userId)
      .where(sql`state = 'active'`),
  ],
);
