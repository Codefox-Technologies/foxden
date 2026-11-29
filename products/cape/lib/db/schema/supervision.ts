import { integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";

/** Stage 5e (plan 04 Phase 4): the three supervision modes, as `supervisions.mode` stores them. */
export const SUPERVISION_MODES = ["listen", "whisper", "barge"] as const;
export type SupervisionMode = typeof SUPERVISION_MODES[number];
export type SupervisionEndReason = "stopped" | "call-ended" | "lead-left" | "scope_recheck" | "external_transfer" | "sensitive_pause"
  | "superseded" | "join_failed" | "mode_unproven" | "lead_busy";

/** A lead's authority to be in one call as a monitor (0050; like `agent_sessions`: a generation, one active per user). */
export const monitorSessions = pgTable("monitor_sessions", {
  id: text("id").primaryKey(), // mon_
  tenantId: text("tenant_id").notNull(),
  userId: text("user_id").notNull(),
  generation: integer("generation").notNull(),
  state: text("state").notNull().default("active"), // 'active' | 'ended'
  userAgent: text("user_agent"),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  endedAt: timestamp("ended_at", { withTimezone: true }),
});

/** One monitoring of one call by one lead (0050) — SQL is normative. */
export const supervisions = pgTable("supervisions", {
  id: text("id").primaryKey(), // spv_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  leadUserId: text("lead_user_id").notNull(),
  monitorSessionId: text("monitor_session_id").notNull(),
  monitorSessionGeneration: integer("monitor_session_generation").notNull(),
  targetUserId: text("target_user_id").notNull(),
  joinTokenId: text("join_token_id"),
  legId: text("leg_id"),
  coachLegId: text("coach_leg_id"),
  mode: text("mode").$type<SupervisionMode>().notNull(),
  modeAskedAt: timestamp("mode_asked_at", { withTimezone: true }).notNull().defaultNow(),
  modeCommandId: text("mode_command_id"),
  appliedMode: text("applied_mode").$type<SupervisionMode>(),
  appliedAt: timestamp("applied_at", { withTimezone: true }),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  joinedAt: timestamp("joined_at", { withTimezone: true }),
  agentNotifiedAt: timestamp("agent_notified_at", { withTimezone: true }),
  agentNotifiedMode: text("agent_notified_mode").$type<SupervisionMode>(),
  agentNotices: jsonb("agent_notices").$type<Array<{ mode: SupervisionMode; at: string; agentSessionId?: string }>>().notNull().default([]),
  droppedAt: timestamp("dropped_at", { withTimezone: true }),
  droppedReason: text("dropped_reason"),
  endedAt: timestamp("ended_at", { withTimezone: true }),
  endReason: text("end_reason").$type<SupervisionEndReason>(),
  endDetail: text("end_detail"),
});
