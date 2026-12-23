import { boolean, index, integer, pgTable, text, timestamp } from "drizzle-orm/pg-core";

export const holdSpans = pgTable("hold_spans", {
  id: text("id").primaryKey(), // hsp_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  legId: text("leg_id").notNull(),
  cause: text("cause").notNull(), // 'agent' 
  //  'reattach' 
  //  'transfer' 
  //  'consult'
  requestedBySessionId: text("requested_by_session_id"),
  holdOperationId: text("hold_operation_id").notNull(),
  unholdOperationId: text("unhold_operation_id"),
  requestedAt: timestamp("requested_at", { withTimezone: true }).notNull().defaultNow(),
  heldConfirmedAt: timestamp("held_confirmed_at", { withTimezone: true }),
  heldAt: timestamp("held_at", { withTimezone: true }),
  unholdRequestedAt: timestamp("unhold_requested_at", { withTimezone: true }),
  unheldConfirmedAt: timestamp("unheld_confirmed_at", { withTimezone: true }),
  unheldAt: timestamp("unheld_at", { withTimezone: true }),
  closedAt: timestamp("closed_at", { withTimezone: true }),
  closeReason: text("close_reason"), // 'unheld' | 'call-ended'
}, t => [index("hold_spans_interaction_idx").on(t.interactionId, t.requestedAt)]);

export const queues = pgTable("queues", {
  id: text("id").primaryKey(), // que_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  name: text("name").notNull(),
  isDefault: boolean("is_default").notNull().default(false),
  maxWaitSeconds: integer("max_wait_seconds").notNull().default(120),
  /** T: the service level is met when answered within it. S: a shorter wait is a short abandon. */
  slThresholdSeconds: integer("sl_threshold_seconds").notNull().default(20),
  shortAbandonSeconds: integer("short_abandon_seconds").notNull().default(5),
  aiEnabled: boolean("ai_enabled").notNull().default(true),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
});

export const transfers = pgTable("transfers", {
  id: text("id").primaryKey(), // trf_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  kind: text("kind").notNull(), // 'agent' | 'queue' | 'external-anchored'
  fromUserId: text("from_user_id").notNull(),
  fromAgentSessionId: text("from_agent_session_id").notNull(),
  fromLegId: text("from_leg_id").notNull(),
  targetUserId: text("target_user_id"),
  targetQueueId: text("target_queue_id"),
  originVisitId: text("origin_visit_id"),
  note: text("note"),
  state: text("state").notNull(), // 'offered' | 'accepted' | 'completed' | 'failed' | 'cancelled'
  routingGeneration: integer("routing_generation").notNull(),
  initiatedAt: timestamp("initiated_at", { withTimezone: true }).notNull().defaultNow(),
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  acceptedSessionId: text("accepted_session_id"),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  failureCause: text("failure_cause"), // 'setup' | 'no-answer' | 'refused' | 'connect'
  reservationUntil: timestamp("reservation_until", { withTimezone: true }),
  returnTarget: text("return_target"), // 'originator' | 'queue'
  returnState: text("return_state"), // 'offered' | 'accepted' | 'connected' | 'failed' | 'cancelled'
  returnOfferedAt: timestamp("return_offered_at", { withTimezone: true }),
  returnAcceptedAt: timestamp("return_accepted_at", { withTimezone: true }),
  returnResolvedAt: timestamp("return_resolved_at", { withTimezone: true }),
  returnFailureCause: text("return_failure_cause"),
  returnVisitId: text("return_visit_id"),
  destinationId: text("destination_id"),
  externalLegId: text("external_leg_id"),
  originateCommandId: text("originate_command_id"),
  maxSeconds: integer("max_seconds"),
  externalEndedAt: timestamp("external_ended_at", { withTimezone: true }),
  cappedAt: timestamp("capped_at", { withTimezone: true }),
  rescueVisitId: text("rescue_visit_id"),
  /** The outside consult this hand-over came from: its leg, dialled by the consult, not by this transfer. */
  consultId: text("consult_id"),
});

export const transferDestinations = pgTable("transfer_destinations", {
  id: text("id").primaryKey(), // xtd_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  label: text("label").notNull(),
  e164: text("e164").notNull(),
  maxMinutes: integer("max_minutes").notNull().default(30),
  createdBy: text("created_by"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  archivedAt: timestamp("archived_at", { withTimezone: true }),
  archivedBy: text("archived_by"),
});

/**
 * A lead's directed offer of one waiting caller. One open row per call; it lapses 10 s after it was made if never delivered, 15 s after delivery
 * otherwise, and the caller goes back to everyone.
 */
export const offerAssignments = pgTable("offer_assignments", {
  id: text("id").primaryKey(), // oas_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  visitId: text("visit_id").notNull(),
  targetUserId: text("target_user_id").notNull(),
  targetSessionId: text("target_session_id").notNull(),
  byUserId: text("by_user_id").notNull(),
  kind: text("kind").notNull(), // 'assign' | 'pull'
  state: text("state").notNull().default("offered"), // 'offered' | 'accepted' | 'expired' | 'declined' | 'cancelled'
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  deliveredAt: timestamp("delivered_at", { withTimezone: true }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  missFamily: integer("miss_family"), // 8 = delivered, not taken (a miss); 7 = never delivered (not one)
});

/** A consult of a colleague, who joins the caller's own conference while the caller is on hold. */
export const consults = pgTable("consults", {
  id: text("id").primaryKey(), // csl_
  tenantId: text("tenant_id").notNull(),
  clientId: text("client_id").notNull(),
  interactionId: text("interaction_id").notNull(),
  fromUserId: text("from_user_id").notNull(),
  fromAgentSessionId: text("from_agent_session_id").notNull(),
  fromLegId: text("from_leg_id").notNull(),
  targetKind: text("target_kind").notNull().default("agent"), // 'agent' 
  //  'external'
  targetUserId: text("target_user_id"),
  targetAgentSessionId: text("target_agent_session_id"),
  targetLegId: text("target_leg_id"),
  destinationId: text("destination_id"),
  originateCommandId: text("originate_command_id"),
  note: text("note"),
  state: text("state").notNull().default("holding"), // holding | offered | accepted | connected | conferenced | completed | cancelled | failed
  failureCause: text("failure_cause"), // hold-failed | setup | no-answer | refused | connect | target-left
  /** handed-over | back-to-caller | three-way-ended | caller-hung-up | call-ended | originator-lost | taken-over | max-seconds | hold-cap */
  closeReason: text("close_reason"),
  leftByUserId: text("left_by_user_id"),
  holdOperationId: text("hold_operation_id"),
  maxSeconds: integer("max_seconds").notNull().default(300),
  initiatedAt: timestamp("initiated_at", { withTimezone: true }).notNull().defaultNow(),
  alertedAt: timestamp("alerted_at", { withTimezone: true }),
  acceptedAt: timestamp("accepted_at", { withTimezone: true }),
  connectedAt: timestamp("connected_at", { withTimezone: true }),
  conferencedAt: timestamp("conferenced_at", { withTimezone: true }),
  ownerLostAt: timestamp("owner_lost_at", { withTimezone: true }),
  /** When the caller became the colleague's; null = she only consulted. */
  targetTookAt: timestamp("target_took_at", { withTimezone: true }),
  resolvedAt: timestamp("resolved_at", { withTimezone: true }),
});
