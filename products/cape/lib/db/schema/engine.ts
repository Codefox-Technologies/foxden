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
  uniqueIndex,
} from "drizzle-orm/pg-core";

/**
 * A decision transaction: one pass of the engine, committing its events, its
 * intents and its reservation holds together (CMD-2, `05` EX-2).
 *
 * It exists because the executor needs an order and `06` ID-9 takes away the
 * two obvious ones: ids are random by design, and `createdAt` is identical to
 * the microsecond for every command of one transaction.
 *
 * `seq` is ALLOCATION order, which equals commit order only while decision
 * transactions do not overlap. The engine buys that by holding the active
 * `engine_leases` row locked for the length of each decision — serialised
 * against itself, not merely fenced against a deposed writer. Without that
 * lock the column quietly means nothing.
 */
export const decisions = pgTable("decisions", {
  seq: bigserial("seq", { mode: "bigint" }).primaryKey(),
  id: text("id").notNull().unique(),
  leaderEpoch: integer("leader_epoch").notNull(),
  /** Transaction-START time in Postgres, not the commit instant. `seq` orders decisions; this is for humans. */
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The append-only event log (`00` §1.4): calls, agent sessions and metrics are
 * projections of it, never the other way round.
 *
 * `logPosition` is the ordering, because `06` r2 ID-9/ID-10 make ids random on
 * purpose — every place that needs "which came first" (the ID-11 work-order
 * tiebreak, replay, deterministic projection) reads this column, under the same
 * serialisation caveat as `decisions.seq`.
 *
 * The envelope is deliberately wider than type + payload. The full per-stream
 * catalogue is M1 (`02` §10.2), but a Day-1 fact recorded without its causation,
 * its generations and the quality of its timing cannot be replayed or used as
 * gate evidence — and producing gate evidence is what M0 is for.
 */
export const callEvents = pgTable(
  "call_events",
  {
    logPosition: bigserial("log_position", { mode: "bigint" }).primaryKey(),
    id: text("id").notNull().unique(),
    /** The envelope's own version, so a replay knows which shape it is reading. */
    envelopeVersion: integer("envelope_version").notNull().default(1),
    decisionSeq: bigint("decision_seq", { mode: "bigint" }).references(() => decisions.seq, {
      onDelete: "restrict",
    }),
    tenantId: text("tenant_id"),
    clientId: text("client_id"),
    interactionId: text("interaction_id"),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    /** The writer's lease epoch at commit (GEN-1 `leaderEpoch`). */
    leaderEpoch: integer("leader_epoch").notNull(),
    /** Never fabricated: an engine-initiated decision has no causing observation (OBS-1). */
    causedByObservationId: text("caused_by_observation_id"),
    causedByCommandId: text("caused_by_command_id"),
    causedByOperationId: text("caused_by_operation_id"),
    routingGeneration: integer("routing_generation"),
    agentSessionGeneration: integer("agent_session_generation"),
    /**
     * When the world changed — nullable, with NO default. A default of `now()`
     * would answer "when did this happen?" with "when we wrote it down", and a
     * `local` timing quality would then stamp that substitution as a fact timed
     * on our own clock. For a provider-derived event both are false, and OBS-12
     * is explicit that a time is never invented.
     */
    occurredAt: timestamp("occurred_at", { withTimezone: true }),
    /** When we wrote it down, which we always know. */
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * When the ACD applied the causing observation, which OBS-22 makes the
     * anchor for timers (the orphan clock starts there). Deliberately NOT "when
     * a projection consumed this row": a projector that lags or replays must
     * never move a timer that has already started.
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
 * An interaction (`int_`): one customer contact, whatever it takes.
 *
 * `routingGeneration` (GEN-1) is bumped whenever ownership may change — an
 * offer group opens, fails or is cancelled, a transfer starts, the interaction
 * is orphaned. It decides who may join, connect to, or be credited with this
 * interaction, and it is checked at decision commit, at admission (ADM-3) and
 * before any join is applied.
 */
export const interactions = pgTable(
  "interactions",
  {
    id: text("id").primaryKey(), // int_
    // A composite `(clientId, tenantId)` foreign key in SQL, not two independent
    // ones: independent keys accept a client belonging to another tenant, which
    // is one query away from one BPO's calls in another's report (FX-18, Scope).
    tenantId: text("tenant_id").notNull(),
    clientId: text("client_id").notNull(),
    direction: text("direction").notNull(), // 'inbound' | 'outbound'
    state: text("state").notNull().default("live"), // 'live' | 'closed'
    routingGeneration: integer("routing_generation").notNull().default(1),
    /**
     * `00` §6's honest facts, and the reason the CRM contract refuses
     * CloudTalk-style inference: an interaction that no human answered says so,
     * rather than being reported as a short call.
     */
    outcome: text("outcome"),
    /** ES-22: an outstanding chargeable origination we could not resolve. */
    unresolvedExecution: text("unresolved_execution").notNull().default("no"), // 'no' | 'yes'
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** 0023: the entry point (§0.5), fixed at creation — a number of this interaction's own client. */
    numberId: text("number_id"),
    /** 0041 (TX-10): who owns the call once two agents have been on it; null = the one admitted agent. */
    ownerUserId: text("owner_user_id"),
    /** 0091 (H14): the organisation its `cape.call.ended` named, written once with it; null: never told to the suite. */
    suiteOrgId: text("suite_org_id"),
  },
  (t) => [index("interactions_scope_idx").on(t.clientId, t.startedAt), index("interactions_number_idx").on(t.clientId, t.numberId, t.startedAt)],
);

/**
 * A leg (`leg_`): one call leg. Minted by the ACD, or by the adapter when it
 * *discovers* one unasked — an unsolicited inbound call is the adapter's to
 * name (ID-3).
 *
 * `attemptId` is present only on a customer-directed origination (§1.2): an
 * inbound customer leg, an agent leg and a supervisor leg all have none. ID-6
 * is the warning that goes with it — the absence of an attempt never means the
 * absence of financial exposure, so cost is accounted from the leg, not from
 * the attempt.
 */
export const legs = pgTable(
  "legs",
  {
    id: text("id").primaryKey(), // leg_
    interactionId: text("interaction_id").notNull(),
    /**
     * Carried so the agent session can be required to be in the SAME tenant:
     * two independent references accept an agent of tenant B on a leg owned by
     * tenant A. Tenant only — one agent legitimately serves several clients
     * inside a tenant.
     */
    tenantId: text("tenant_id").notNull(),
    role: text("role").notNull(), // 'customer' | 'agent' | 'external' | 'supervisor'
    state: text("state").notNull().default("pending"), // 'pending' | 'ringing' | 'answered' | 'ended' | 'unknown'
    /** Present only for a customer-directed origination (`06` r2 §1.2). */
    attemptId: text("attempt_id"),
    /** The agent session that owns this leg's media, where it is an agent leg. */
    /** The agent session that owns this leg's media, where it is an agent leg. */
    agentSessionId: text("agent_session_id"),
    agentSessionGeneration: integer("agent_session_generation"),
    /** `pdr_` — the destination's personal-data reference. The number itself never sits here. */
    subjectRef: text("subject_ref"),
    endCause: text("end_cause"),
    /**
     * OBS-21 as a column: who ended this leg, and `unknown` is a first-class
     * answer. A dispatched hangup of ours is an *attempt*, not causation
     * (`9C` A4), so this stays `unknown` unless correlated effect evidence
     * attributes the end to it.
     */
    endInitiator: text("end_initiator").notNull().default("unknown"),
    startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
    answeredAt: timestamp("answered_at", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  // 0030: a user's legs by session, for the console's Today strip.
  (t) => [index("legs_interaction_idx").on(t.interactionId), index("legs_agent_session_idx").on(t.agentSessionId, t.startedAt).where(sql`agent_session_id IS NOT NULL`)],
);

/** A media session (`med_`): a place where legs hear each other (`06` r2 §1.1). */
export const mediaSessions = pgTable(
  "media_sessions",
  {
    id: text("id").primaryKey(), // med_
    interactionId: text("interaction_id").notNull().references(() => interactions.id, { onDelete: "restrict" }),
    /**
     * `06` §9.1 / `02` TX-1's four purposes. `outbound-prejoin` is the one that
     * cannot be aliased into the others: an agent bridged BEFORE the customer is
     * the topology profile A can never record (RP-3), and it carries its own
     * cleanup policy.
     */
    kind: text("kind").notNull(), // 'main-customer' | 'consult-internal' | 'supervisor-only' | 'outbound-prejoin'
    state: text("state").notNull().default("open"), // 'open' | 'ended'
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [index("media_sessions_interaction_idx").on(t.interactionId)],
);

/**
 * The admission table (`06` r2 ADM-1): the **single authority** on who may be
 * a member of a media session, on every join path.
 *
 * It exists because `05` OB-7's claim that every join passes through our
 * instruction handler is false: Twilio's Participants API originates a call
 * and adds it to the conference without ever asking us, and a previously
 * delivered TwiML document, a redirect and the 16025 fall-through are three
 * more paths (§4.6.1). So the rule is written the other way round — a member
 * is matched against this table *after* it joins (ADM-3), and no row, a
 * refused row or a stale generation means immediate removal.
 *
 * `muteUntilAdmitted` carries ADM-4. Note what it is not: a Twilio mute stops
 * a member speaking and still lets it listen, so mute is not isolation and
 * this column must never be read as though it were (ES-30). Until experiment
 * E-3 demonstrates bidirectional isolation for a topology, only confirmed
 * termination releases that leg's capacity.
 */
export const admissions = pgTable(
  "admissions",
  {
    id: text("id").primaryKey(), // adm_
    mediaSessionId: text("media_session_id").notNull().references(() => mediaSessions.id, { onDelete: "restrict" }),
    /**
     * Carried explicitly so the session AND the leg can be required to belong
     * to it, rather than each merely existing somewhere.
     */
    interactionId: text("interaction_id").notNull().references(() => interactions.id, { onDelete: "restrict" }),
    /**
     * Nullable only for a member the adapter DISCOVERS unasked. A planned
     * Participants-API origination already has an ACD-minted `leg_` before
     * dispatch (ID-3) — it is the provider's SID that does not exist yet.
     */
    legId: text("leg_id"),
    /** The FK (with the interaction) is added by 0004: `operations` is created after this table. */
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
 * The revision and barrier registry (REV-1, FX-11): one row per conflict-bearing
 * resource, holding the two counters the executor's fence compares.
 *
 * They are deliberately separate columns because they answer different
 * questions. `currentRevision` asks *is this mutation still based on the state
 * it read* — and a `strict-revision` command fails when it is not. `barrierSeq`
 * asks *has something preemptive happened since* — and it is checked for
 * **every** fence class, including `epoch-only`, because a hangup that must
 * survive newer decisions must still not act under a raised barrier.
 */
export const resources = pgTable("resources", {
  id: text("id").primaryKey(),
  kind: text("kind").notNull(), // 'interaction' | 'media_session' | 'leg' | 'recording' | 'fork'
  currentRevision: integer("current_revision").notNull().default(0),
  barrierSeq: integer("barrier_seq").notNull().default(0),
  /**
   * FX-13: a resource whose state a late provider-side execution can silently
   * revert. For those, a superseding effect is never declared complete while an
   * older conflicting submission is `execution-unknown` — the engine isolates
   * or fails closed instead.
   */
  conflictClass: text("conflict_class").notNull(), // 'ordinary' | 'last-writer-unsafe'
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/**
 * A join token (`jtk_`): what a browser presents to be let into a media
 * session, and the only path `05` SP-6 relies on for refresh recovery.
 *
 * Single-use and generation-bound: it carries the `routingGeneration` of the
 * interaction and the `agentSessionGeneration` of the agent it was minted for,
 * so a token minted for a tab that has since been superseded is refused rather
 * than admitted into a call that has moved on.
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
    /** 0050: exactly one of an agent session (an agent's accept) or a monitor session (a lead's supervision) — SQL CHECK. */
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
 * An instruction token: the single-use, generation-bound value minted into the
 * voice URL Twilio fetches.
 *
 * `06` r2 OBS-24 is precise about why this is not an inbox row. A TwiML webhook
 * is a *request*, not an event: its idempotency is this token, and a second
 * presentation is **refused**, never deduplicated onto the first. Two different
 * things present a spent token — an authenticated retry for the same bound call
 * (a lost-response redelivery, which may be answered with the same plan at the
 * same revision) and reuse by another call (always refused). Until experiment
 * E-13 establishes which delivered fields actually identify the same bound call
 * across a Twilio retry, **both are refused** (`9C` B): the refusal stands
 * until the distinction is established, never the other way round.
 */
export const instructionTokens = pgTable(
  "instruction_tokens",
  {
    id: text("id").primaryKey(),
    tokenHash: text("token_hash").notNull().unique(), // sha256 hex
    interactionId: text("interaction_id").references(() => interactions.id, { onDelete: "restrict" }),
    mediaSessionId: text("media_session_id"),
    routingGeneration: integer("routing_generation").notNull(),
    /** The plan this token buys, at the revision it was minted against. */
    plan: jsonb("plan").$type<Record<string, unknown>>().notNull(),
    planRevision: integer("plan_revision").notNull(),
    purpose: text("purpose").notNull(), // 'inbound' | 'agent-join' | 'originate' | 'fallback'
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    spentAt: timestamp("spent_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
);
