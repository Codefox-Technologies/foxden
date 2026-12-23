import { sql } from "drizzle-orm";
import {
  bigint,
  bigserial,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
} from "drizzle-orm/pg-core";

/**
 * One pass of the engine, committing its events, intents and reservation holds together. Ids are random and `createdAt` is identical within a
 * transaction, so `seq` is the order. It is allocation order, which equals commit order only because the engine holds the active
 * `engine_leases` row locked for the length of each decision.
 */
export const decisions = pgTable("decisions", {
  seq: bigserial("seq", { mode: "bigint" }).primaryKey(),
  id: text("id").notNull().unique(),
  leaderEpoch: integer("leader_epoch").notNull(),
  /** Transaction-START time in Postgres, not the commit instant. `seq` orders decisions; this is for humans. */
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The append-only event log: calls, agent sessions and metrics are projections of it, never the other way round. Order by `logPosition`: ids
 * are random on purpose, and it holds only under the serialisation `decisions.seq` needs.
 */
export const callEvents = pgTable(
  "call_events",
  {
    logPosition: bigserial("log_position", { mode: "bigint" }).primaryKey(),
    id: text("id").notNull().unique(),
    envelopeVersion: integer("envelope_version").notNull().default(1),
    decisionSeq: bigint("decision_seq", { mode: "bigint" }).references(() => decisions.seq, {
      onDelete: "restrict",
    }),
    tenantId: text("tenant_id"),
    clientId: text("client_id"),
    interactionId: text("interaction_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** The writer's lease epoch at commit. */
    leaderEpoch: integer("leader_epoch").notNull(),
    /** Never fabricated: an engine-initiated decision has no causing observation. */
    causedByObservationId: text("caused_by_observation_id"),
    causedByCommandId: text("caused_by_command_id"),
    causedByOperationId: text("caused_by_operation_id"),
    routingGeneration: integer("routing_generation"),
    agentSessionGeneration: integer("agent_session_generation"),
    /**
     * When the world changed; nullable, with NO default. `now()` would answer "when did this happen?" with "when we wrote it down". A time is
     * never invented.
     */
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    /** When we wrote it down, which we always know. */
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * When the engine applied the causing observation: the anchor for timers. Deliberately NOT when a projection consumed this row: a projector
     * that lags must never move a timer that has already started.
     */
    engineAppliedAt: timestamp("engine_applied_at", { withTimezone: true }),
    timingQuality: text("timing_quality").notNull().default("unknown"),
    errorBoundMs: integer("error_bound_ms"),
    completeness: text("completeness").notNull().default("unknown"),
    boundEarliest: timestamp("bound_earliest", { withTimezone: true }),
    boundLatest: timestamp("bound_latest", { withTimezone: true }),
  },
  (t) => [
    index("call_events_interaction_idx").on(t.interactionId, t.logPosition),
    index("call_events_type_idx").on(t.type, t.logPosition),
  ],
);

/**
 * `routingGeneration` is bumped whenever ownership may change. It decides who may join, connect to, or be credited with this interaction, and
 * is checked at decision commit, at admission and before any join is applied.
 */
export const interactions = pgTable(
  "interactions",
  {
    id: text("id").primaryKey(), // int_
    // A composite `(clientId, tenantId)` foreign key in SQL, not two independent ones: those would accept a client
    // belonging to another tenant.
    tenantId: text("tenant_id").notNull(),
    clientId: text("client_id").notNull(),
    direction: text("direction").notNull(), // 'inbound' | 'outbound'
    state: text("state").notNull().default("live"), // 'live' | 'closed'
    routingGeneration: integer("routing_generation").notNull().default(1),
    outcome: text("outcome"),
    unresolvedExecution: text("unresolved_execution").notNull().default("no"), // 'no' | 'yes'
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** The entry point, fixed at creation: a number of this interaction's own client. */
    numberId: text("number_id"),
    /** Who owns the call once two agents have been on it; null = the one admitted agent. */
    ownerUserId: text("owner_user_id"),
    /** The organisation its `cape.call.ended` named, written once with it; null: never told to the suite. */
    suiteOrgId: text("suite_org_id"),
  },
  (t) => [index("interactions_scope_idx").on(t.clientId, t.startedAt), index("interactions_number_idx").on(t.clientId, t.numberId, t.startedAt)],
);

/**
 * `attemptId` is present only on a customer-directed origination. Its absence never means the absence of cost: cost is
 * accounted from the leg.
 */
export const legs = pgTable(
  "legs",
  {
    id: text("id").primaryKey(), // leg_
    interactionId: text("interaction_id").notNull(),
    /**
     * Carried so the agent session can be required to be in the SAME tenant. Tenant only: one agent may serve several
     * clients in a tenant.
     */
    tenantId: text("tenant_id").notNull(),
    role: text("role").notNull(), // 'customer' | 'agent' | 'external' | 'supervisor'
    state: text("state").notNull().default("pending"), // 'pending' | 'ringing' | 'answered' | 'ended' | 'unknown'
    /** Present only for a customer-directed origination. */
    attemptId: text("attempt_id"),
    agentSessionId: text("agent_session_id"),
    agentSessionGeneration: integer("agent_session_generation"),
    /** `pdr_`: the destination's personal-data reference. The number itself never sits here. */
    subjectRef: text("subject_ref"),
    endCause: text("end_cause"),
    /**
     * `unknown` is a first-class answer: a hangup we dispatched is an attempt, not causation, so this stays `unknown` unless correlated evidence
     * attributes the end to it.
     */
    endInitiator: text("end_initiator").notNull().default("unknown"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [index("legs_interaction_idx").on(t.interactionId), index("legs_agent_session_idx").on(t.agentSessionId, t.startedAt).where(sql`agent_session_id IS NOT NULL`)],
);

export const mediaSessions = pgTable(
  "media_sessions",
  {
    id: text("id").primaryKey(), // med_
    interactionId: text("interaction_id").notNull().references(() => interactions.id, { onDelete: "restrict" }),
    /**
     * `outbound-prejoin` cannot be aliased into the others: an agent bridged BEFORE the customer is the topology profile A can never record, and
     * it carries its own cleanup policy.
     */
    kind: text("kind").notNull(), // 'main-customer' | 'consult-internal' | 'supervisor-only' | 'outbound-prejoin'
    state: text("state").notNull().default("open"), // 'open' | 'ended'
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [index("media_sessions_interaction_idx").on(t.interactionId)],
);

/**
 * The single authority on who may be a member of a media session. A member is matched against this table after it joins, because not every join
 * passes our instruction handler: Twilio's Participants API adds one without asking us. No row, a refused row or a stale generation means
 * immediate removal. A Twilio mute still lets a member listen, so `muteUntilAdmitted` is not isolation.
 */
export const admissions = pgTable(
  "admissions",
  {
    id: text("id").primaryKey(), // adm_
    mediaSessionId: text("media_session_id").notNull().references(() => mediaSessions.id, { onDelete: "restrict" }),
    /** Carried so the session AND the leg can be required to belong to it, rather than each merely existing somewhere. */
    interactionId: text("interaction_id").notNull().references(() => interactions.id, { onDelete: "restrict" }),
    /**
     * Nullable only for a member the adapter discovers unasked. A planned origination already has its `leg_` before
     * dispatch.
     */
    legId: text("leg_id"),
    /** The FK (with the interaction) is added in a later migration: `operations` is created after this table. */
    operationId: text("operation_id").notNull(),
    routingGeneration: integer("routing_generation").notNull(),
    agentSessionGeneration: integer("agent_session_generation"),
    role: text("role").notNull(), // 'customer' | 'agent' | 'external' | 'supervisor'
    state: text("state").notNull().default("pending"), // 'pending' | 'admitted' | 'refused'
    muteUntilAdmitted: text("mute_until_admitted").notNull().default("yes"), // 'yes' | 'no'
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
  },
  (t) => [index("admissions_session_idx").on(t.mediaSessionId, t.state)],
);

/**
 * One row per conflict-bearing resource. `currentRevision`: is this mutation still based on the state it read. `barrierSeq`: has something
 * preemptive happened since; checked for every fence class, including `epoch-only`, because a hangup that must survive newer decisions must
 * still not act under a raised barrier.
 */
export const resources = pgTable("resources", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // 'interaction' | 'media_session' | 'leg' | 'recording' | 'fork'
  currentRevision: integer("current_revision").notNull().default(0),
  barrierSeq: integer("barrier_seq").notNull().default(0),
  /**
   * `last-writer-unsafe`: a late provider-side execution can silently revert it, so a superseding effect is never declared complete while an
   * older conflicting submission is `execution-unknown`.
   */
  conflictClass: text("conflict_class").notNull(), // 'ordinary' | 'last-writer-unsafe'
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * What a browser presents to be let into a media session. Single-use and bound to the interaction's `routingGeneration` and the agent's session
 * generation, so a token minted for a superseded tab is refused.
 */
export const joinTokens = pgTable(
  "join_tokens",
  {
    id: text("id").primaryKey(), // jtk_
    tokenHash: text("token_hash").notNull().unique(), // sha256 hex; the raw token is never stored
    // A composite `(mediaSessionId, interactionId)` foreign key in SQL: a token
    // may not name interaction A and a media session belonging to interaction B.
    interactionId: text("interaction_id").notNull(),
    mediaSessionId: text("media_session_id").notNull(),
    /** Carried so the agent session can be required to be in the SAME tenant. */
    tenantId: text("tenant_id").notNull(),
    /** Exactly one of an agent session (an agent's accept) or a monitor session (a lead's supervision): SQL CHECK. */
    agentSessionId: text("agent_session_id"),
    agentSessionGeneration: integer("agent_session_generation"),
    monitorSessionId: text("monitor_session_id"),
    monitorSessionGeneration: integer("monitor_session_generation"),
    routingGeneration: integer("routing_generation").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    usedAt: timestamp("used_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("join_tokens_interaction_idx").on(t.interactionId)],
);

/**
 * The single-use value minted into the voice URL Twilio fetches. A TwiML webhook is a request, not an event: a second presentation is refused,
 * never deduplicated onto the first, even when it may be a genuine retry, as no delivered field is proven to tell the two apart.
 */
export const instructionTokens = pgTable(
  "instruction_tokens",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(), // sha256 hex
    interactionId: text("interaction_id").references(() => interactions.id, { onDelete: "restrict" }),
    mediaSessionId: text("media_session_id"),
    routingGeneration: integer("routing_generation").notNull(),
    plan: jsonb("plan").$type<Record<string, unknown>>().notNull(),
    planRevision: integer("plan_revision").notNull(),
    purpose: text("purpose").notNull(), // 'inbound' | 'agent-join' | 'originate' | 'fallback'
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    spentAt: timestamp("spent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
);
