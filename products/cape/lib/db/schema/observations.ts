import { sql } from "drizzle-orm";
import { bigint, bigserial, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { clients, tenants } from "./scope";

/**
 * One live link to a provider, and the scope within which receive order means anything. `generation` is bumped on every reconnect. It orders and
 * dedupes input; it is not a routing fence and must never gate a join, a connect or an agent state change.
 */
export const adapterConnections = pgTable("adapter_connections", {
  id: text("id").primaryKey(), // acn_
  driver: text("driver").notNull(), // 'twilio' | 'asterisk'
  generation: integer("generation").notNull(),
  state: text("state").notNull().default("connected"), // 'connected' | 'disconnected'
  /** The ordinal at which the reconnect inventory finished. */
  inventoryEndOrdinal: integer("inventory_end_ordinal"),
  inventoryComplete: text("inventory_complete"), // 'yes' | 'no' | null (never run)
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

/**
 * Persist first, apply later: every provider callback lands here before anything reads its meaning. `stableKey` is what makes redelivery
 * idempotent. It is not Twilio's `I-Twilio-Idempotency-Token`, which changes between retries. `receiveOrdinal` must never be used to order
 * facts across legs.
 */
export const observationInbox = pgTable(
  "observation_inbox",
  {
    id: bigserial("id", { mode: "bigint" }).primaryKey(),
    adapterConnectionId: text("adapter_connection_id").notNull(),
    adapterConnectionGeneration: integer("adapter_connection_generation").notNull(),
    receiveOrdinal: integer("receive_ordinal").notNull(),
    eventType: text("event_type").notNull(),
    stableKey: text("stable_key").notNull(),
    idempotencyToken: text("idempotency_token"),
    signatureVerified: text("signature_verified").notNull(), // 'yes' | 'no'
    /** The whole delivery, by reference into the erasable raw store. */
    rawPayloadRef: text("raw_payload_ref").notNull(),
    /**
     * A `quarantined` row (its scope could not be determined) is applied to no tenant's state and counted in no
     * tenant's metric.
     */
    state: text("state").notNull().default("pending"), // 'pending' | 'applied' | 'quarantined' | 'refused'
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
  },
  (t) => [
    // Partial on VERIFIED rows: the stable keys are not secrets, so a plain unique index would let an unsigned request
    // take the slot and the genuine callback be dropped as a duplicate. Authenticate, then deduplicate.
    uniqueIndex("observation_inbox_stable_key_idx").on(t.stableKey).where(sql`signature_verified = 'yes'`),
    index("observation_inbox_pending_idx").on(t.state, t.id),
    // The receive order is the only ordering an adapter can guarantee; a repeated ordinal would take it away.
    uniqueIndex("observation_inbox_receive_idx").on(t.adapterConnectionId, t.adapterConnectionGeneration, t.receiveOrdinal),
  ],
);

/**
 * `ownershipState`: an adapter must not guess a tenant; scope comes from a binding on an id we minted, the inbound number, or a later inventory.
 * `timingQuality`: only `local` has a real error bound, and a provider's time is usable only between two facts in the same provider scope.
 * `causingCommandId` and friends are optional: never fabricate a cause to fill the column.
 */
export const observations = pgTable(
  "observations",
  {
    id: text("id").primaryKey(), // obs_
    tenantId: text("tenant_id").references(() => tenants.id, { onDelete: "restrict" }),
    clientId: text("client_id").references(() => clients.id, { onDelete: "restrict" }),
    ownershipState: text("ownership_state").notNull(), // 'attributed' | 'unattributed'
    adapterConnectionId: text("adapter_connection_id").notNull(),
    adapterConnectionGeneration: integer("adapter_connection_generation").notNull(),
    nodeGeneration: text("node_generation"),
    receiveOrdinal: integer("receive_ordinal").notNull(),
    sequenceScopeId: text("sequence_scope_id"),
    sequenceInScope: integer("sequence_in_scope"),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull().default({}),

    providerTime: timestamp("provider_time", { withTimezone: true }),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
    timingQuality: text("timing_quality").notNull(), // 'local' | 'provider-asserted' | 'unknown'
    /** The uncertainty of THIS FACT's timing. Present only when `timingQuality` is `local`. */
    errorBoundMs: integer("error_bound_ms"),
    clockQuality: text("clock_quality").notNull(), // 'synced' | 'unsynced' | 'unknown'
    /**
     * The receiving host's own clock error, separate from the measurement's above: a locally timed fact can sit on a
     * host whose clock is unsynced.
     */
    clockErrorBoundMs: integer("clock_error_bound_ms"),
    /** One logical occurrence gets one `obs_`: after a crash mid-apply the retry must find the one it already minted. */
    inboxId: bigint("inbox_id", { mode: "bigint" }).references(() => observationInbox.id, {
      onDelete: "restrict",
    }),

    interactionId: text("interaction_id"),
    legId: text("leg_id"),
    mediaSessionId: text("media_session_id"),
    recordingId: text("recording_id"),
    /** A recording callback names a provider file, which is a segment (`rsg_`), not the whole recording. */
    recordingSegmentId: text("recording_segment_id"),
    forkId: text("fork_id"),
    attemptId: text("attempt_id"),
    agentSessionId: text("agent_session_id"),
    agentSessionGeneration: integer("agent_session_generation"),
    /** The admission row matched. **Absent means not admitted**, which is actionable. */
    admissionId: text("admission_id"),

    causingOperationId: text("causing_operation_id"),
    causingCommandId: text("causing_command_id"),
    causingSubmissionId: text("causing_submission_id"),
    generationsEchoed: jsonb("generations_echoed").$type<Record<string, number>>(),

    rawCause: text("raw_cause"),
    causeClass: text("cause_class"),
    completeness: text("completeness").notNull(), // 'observed' | 'inferred' | 'bounded' | 'unknown'
    inferredFrom: text("inferred_from"),
    /** A bound needs **two** real anchors; with one, the value is `unknown`. */
    boundEarliest: timestamp("bound_earliest", { withTimezone: true }),
    boundLatest: timestamp("bound_latest", { withTimezone: true }),
    initiator: text("initiator").notNull().default("unknown"), // 'customer' | 'agent' | 'system' | 'external' | 'unknown'
    source: text("source").notNull(), // 'provider-event' | 'provider-fetch' | 'inventory' | 'softphone' | 'executor' | 'node-journal'
    rawPayloadRef: text("raw_payload_ref").notNull(),
  },
  (t) => [
    index("observations_interaction_idx").on(t.interactionId, t.receivedAt),
    index("observations_command_idx").on(t.causingCommandId),
    index("observations_unattributed_idx").on(t.ownershipState, t.receivedAt),
  ],
);

/**
 * Our id ↔ the provider's. Provider identifiers MUST NOT appear in engine state, the event log, projections, the API, MCP, webhooks or the UI,
 * including as sequence scopes. They live here and in the erasable raw store only.
 */
export const adapterBindings = pgTable(
  "adapter_bindings",
  {
    id: text("id").primaryKey(),
    driver: text("driver").notNull(),
    ourId: text("our_id").notNull(),
    ourKind: text("our_kind").notNull(), // 'leg' | 'media_session' | 'recording' | 'recording_segment' | 'fork' | 'sequence_scope'
    providerId: text("provider_id").notNull(),
    /** The provider account this identifier belongs to: a Twilio SID is unique within an account. It stays in this table. */
    providerScope: text("provider_scope").notNull(),
    createdByCommandId: text("created_by_command_id"),
    createdByObservationId: text("created_by_observation_id"),
    /** A binding predating the inventory window is the only one a synthesised end may touch. */
    state: text("state").notNull().default("live"), // 'live' | 'ended' | 'unknown'
    boundAt: timestamp("bound_at", { withTimezone: true }).notNull().defaultNow(),
    endedAt: timestamp("ended_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("adapter_bindings_provider_idx").on(t.driver, t.providerScope, t.providerId, t.ourKind),
    index("adapter_bindings_our_idx").on(t.ourId),
  ],
);

/**
 * Every provider payload, kept by reference so an erasure request can delete the bytes without tearing holes in the
 * event log.
 */
export const rawPayloads = pgTable(
  "raw_payloads",
  {
    id: text("id").primaryKey(),
    driver: text("driver").notNull(),
    kind: text("kind").notNull(), // 'webhook' | 'response' | 'inventory'
    body: jsonb("body").$type<Record<string, unknown>>(),
    headers: jsonb("headers").$type<Record<string, string>>(),
    erasedAt: timestamp("erased_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("raw_payloads_created_idx").on(t.createdAt)],
);
