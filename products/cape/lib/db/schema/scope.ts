import { sql } from "drizzle-orm";
import { boolean, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { users } from "./auth";
import type { DriverId } from "@/lib/driver/types";

/**
 * Scope: the tenant/client pair that every intent, observation and row carries
 * (`06` r2 §1, CMD-1, OBS-1). A tenant is one call centre; a client is one of
 * that tenant's own customers. Codefox itself is a tenant with a single client.
 *
 * The boundary is first-class from the first table rather than retrofitted at
 * M4, because two clients may legitimately hold the same customer phone number
 * and the same CRM record id (`00` §6), so a query that forgets the client is
 * not slightly wrong — it returns another client's calls.
 */
export const tenants = pgTable("tenants", {
  id: text("id").primaryKey(), // tnt_
  name: text("name").notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  /** 0037 (MS-4): consecutive genuine misses that set an agent Away (missed calls); 1–5, default 2. */
  missedOfferLimit: integer("missed_offer_limit").notNull().default(2),
  /** 0080: the longest voicemail a caller can leave, in seconds; 30–600, default 120. */
  voicemailMaxSeconds: integer("voicemail_max_seconds").notNull().default(120),
  /** 0080: the longest an agent stays in wrap-up after a call before Cape treats her as free; 30–1800, default 300. */
  wrapupSeconds: integer("wrapup_seconds").notNull().default(300),
});

export const clients = pgTable(
  "clients",
  {
    id: text("id").primaryKey(), // cli_
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    name: text("name").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    /** 0050 (D3): `always` tells the agent whenever a lead listens; `silent-listen-allowed` needs the written confirmation below. */
    monitoringNotice: text("monitoring_notice").$type<"always" | "silent-listen-allowed">().notNull().default("always"),
    monitoringDisclosureConfirmedBy: text("monitoring_disclosure_confirmed_by"),
    monitoringDisclosureConfirmedAt: timestamp("monitoring_disclosure_confirmed_at", { withTimezone: true }),
    monitoringDisclosureText: text("monitoring_disclosure_text"),
  },
  (t) => [index("clients_tenant_idx").on(t.tenantId)],
);

/**
 * The inbound number → client mapping, which `06` r2 OBS-4 makes one of only
 * three permitted ways to attribute an observation to a scope. An inbound call
 * to a number that is not here attributes to **no client**: it reaches the
 * out-of-domain fallback (`00` §2.4) and its observations are quarantined
 * (OBS-3), rather than being guessed into the nearest tenant.
 *
 * `greeting` is data on the number because `00` §5 puts the greeting line on
 * the offer card and an agent answering for four clients must be told which
 * one they are answering for.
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
    /** Caller-facing messages (0008); null = the product default wording. */
    closedMessage: text("closed_message"),
    noAgentsMessage: text("no_agents_message"),
    timeoutMessage: text("timeout_message"),
    /** 0013: the M1 menu template and its settings (`lib/engine/plan/menu.ts`). */
    menuTemplate: text("menu_template").notNull().default("straight-to-queue"),
    menuSettings: jsonb("menu_settings").$type<Record<string, unknown>>().notNull().default({}),
    /** 0014: record calls on this number (and play the notice), when the tenant's policy records too. */
    recordCalls: boolean("record_calls").notNull().default(true),
    /** 0040 (plan 05 A1): send this number's recorded calls to AI, when the tenant's policy does too. */
    aiEnabled: boolean("ai_enabled").notNull().default(true),
    /** 0094: the welcome and the hold music; off, a waiting caller hears the ringback. */
    callerIntro: boolean("caller_intro").notNull().default(false),
    /** 0019 / `05` ID-5: the voice driver this number belongs to; must equal the instance's (`lib/admin/numbers.ts`). */
    driver: text("driver").$type<DriverId>().notNull().default("twilio"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("numbers_client_idx").on(t.clientId)],
);

/**
 * An agent session (`ses_`): one agent, one login, one device — `06` r2 §1.1's
 * first "session" word, kept distinct from a media session (`med_`).
 *
 * `generation` is `agentSessionGeneration` (GEN-1): bumped on every claim of
 * authority (login, tab, device, reload), and the thing that decides which
 * browser holds this agent's media. A join token, an admission row and every
 * agent-leg command carry it, and the executor refuses a command whose
 * generation is not the agent's current one (FX-18, Session authority) —
 * except for the destructive cleanup FX-20 exempts, which is precisely the
 * command that has to run *after* a session is gone.
 *
 * One row per agent is authoritative at a time; `state` retires the others.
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
    /** 0016: a lead's forced offline, queued while the agent was busy. All three or none. */
    pendingOfflineAt: timestamp("pending_offline_at", { withTimezone: true }),
    pendingOfflineReason: text("pending_offline_reason"),
    pendingOfflineBy: text("pending_offline_by").references(() => users.id, { onDelete: "restrict" }),
    /** 0017: why an ended session ended, when a lead forced it offline. Both or none; only on an ended session. */
    forcedOfflineReason: text("forced_offline_reason"),
    forcedOfflineBy: text("forced_offline_by").references(() => users.id, { onDelete: "restrict" }),
    /** 0037 (MS-2 … MS-5): genuine misses in a row, and Away (missed calls) once they reach the tenant's limit. Both away columns or neither. */
    consecutiveMisses: integer("consecutive_misses").notNull().default(0),
    awayReason: text("away_reason"), // 'missed-offers'
    awaySince: timestamp("away_since", { withTimezone: true }),
  },
  (t) => [
    index("agent_sessions_user_idx").on(t.userId, t.state),
    // One live authority per agent. A second tab claiming the agent bumps the
    // generation and ends the previous row in the same transaction, so this
    // index is what makes "one authoritative session" a database fact rather
    // than an application convention.
    uniqueIndex("agent_sessions_one_active_idx")
      .on(t.userId)
      .where(sql`state = 'active'`),
  ],
);
