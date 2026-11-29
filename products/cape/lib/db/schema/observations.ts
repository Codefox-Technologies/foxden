import { sql } from "drizzle-orm";
import { bigint, bigserial, index, integer, jsonb, pgTable, text, timestamp, uniqueIndex } from "drizzle-orm/pg-core";
import { clients, tenants } from "./scope";

/**
 * The adapter connection (`acn_`): one live link to a provider, and the scope
 * within which receive order means anything at all.
 *
 * `generation` is `adapterConnectionGeneration` (GEN-1), bumped by the adapter
 * on every reconnect. GEN-2 is the rule that keeps it honest: it is **not** a
 * routing fence and must never gate a join, a connect or an agent state
 * change. It orders and dedupes input, and nothing else.
 */
export const adapterConnections = pgTable("adapter_connections", {
  id: text("id").primaryKey(), // acn_
  driver: text("driver").notNull(), // 'twilio' | 'asterisk'
  generation: integer("generation").notNull(),
  state: text("state").notNull().default("connected"), // 'connected' | 'disconnected'
  /** OBS-8's cut: the ordinal at which the reconnect inventory finished. */
  inventoryEndOrdinal: integer("inventory_end_ordinal"),
  inventoryComplete: text("inventory_complete"), // 'yes' | 'no' | null (never run)
  openedAt: timestamp("opened_at", { withTimezone: true }).notNull().defaultNow(),
  closedAt: timestamp("closed_at", { withTimezone: true }),
});

/**
 * The webhook inbox: **persist first, apply later**.
 *
 * Every provider callback lands here, signature-verified, before anything reads
 * its meaning. That ordering is what makes the whole event path recoverable —
 * an engine that crashes between receiving and applying has lost nothing, and
 * `05` §4's durable inbox requirement is this table.
 *
 * `stableKey` is the adapter's per-event-type identity tuple (OBS-24), and the
 * unique index on it is what makes redelivery idempotent. It is deliberately
 * **not** Twilio's `I-Twilio-Idempotency-Token`: that header is documented as
 * the way to *distinguish* retry attempts, so it changes between them and
 * cannot be a semantic key (OBS-23). We store it anyway, for correlating a
 * delivery's retries and for support, and it never decides whether an event is
 * applied.
 *
 * `receiveOrdinal` is strictly increasing within `(connection, generation)` and
 * is the only ordering an adapter can guarantee (OBS-6/OBS-7): it must never be
 * used to order facts across legs.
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
     * `pending` → `applied`, or `quarantined` when the scope could not be
     * determined (OBS-2/OBS-3). A quarantined row is applied to no tenant's
     * state, counted in no tenant's metric and used to resolve no command.
     */
    state: text("state").notNull().default("pending"), // 'pending' | 'applied' | 'quarantined' | 'refused'
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    appliedAt: timestamp("applied_at", { withTimezone: true }),
  },
  (t) => [
    // Partial on VERIFIED rows: the dedupe slot belongs to authenticated
    // deliveries. The Twilio stable keys are (CallSid, CallStatus,
    // SequenceNumber) — not secrets — so a plain unique index would let an
    // unsigned request take the slot and the genuine callback arrive, collide
    // and be dropped as a duplicate. Authenticate, then deduplicate.
    uniqueIndex("observation_inbox_stable_key_idx").on(t.stableKey).where(sql`signature_verified = 'yes'`),
    index("observation_inbox_pending_idx").on(t.state, t.id),
    // OBS-6 calls `receiveOrdinal` "the only ordering an adapter can
    // guarantee"; a repeated ordinal would take that away too.
    uniqueIndex("observation_inbox_receive_idx").on(t.adapterConnectionId, t.adapterConnectionGeneration, t.receiveOrdinal),
  ],
);

/**
 * A normalised observation (`obs_`): the envelope of `06` r2 §6.1, as the
 * engine sees it.
 *
 * Three fields carry most of the contract's weight:
 *
 *  - `ownershipState` — an adapter MUST NOT guess a tenant (OBS-2). Scope comes
 *    from a binding on an id we minted, from the inbound number → client map,
 *    or from a later inventory. Anything else is `unattributed` and goes
 *    nowhere near a tenant's state.
 *  - `timingQuality` — `local` is the only kind with a real error bound
 *    (OBS-16). A provider's asserted time is usable only *between two facts in
 *    the same provider scope*, never across domains, and every hard threshold
 *    in the product is measured locally by audio probes instead (OBS-18).
 *  - `causingCommandId` and friends are **optional**. Unsolicited observations
 *    carry none of them and the engine must accept their absence (OBS-1);
 *    fabricating a cause to fill the column is exactly the failure the rule
 *    exists to prevent.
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
    /** The uncertainty of THIS FACT's timing — present only when `timingQuality` is `local`. */
    errorBoundMs: integer("error_bound_ms"),
    clockQuality: text("clock_quality").notNull(), // 'synced' | 'unsynced' | 'unknown'
    /**
     * The receiving HOST's own clock error (`06` §6.1: `clockQuality` "plus its
     * own errorBoundMs"). Separate from the column above because they answer
     * different questions — one describes the measurement, the other the ruler
     * — and collapsing them loses the case OBS-20 exists for: a locally timed
     * fact on a host whose clock is unsynced.
     */
    clockErrorBoundMs: integer("clock_error_bound_ms"),
    /**
     * The inbox row this was minted from. One logical occurrence gets one
     * `obs_`: after a crash mid-apply the retry must find the observation it
     * already minted, not mint a second for the same delivery.
     */
    inboxId: bigint("inbox_id", { mode: "bigint" }).references(() => observationInbox.id, {
      onDelete: "restrict",
    }),

    interactionId: text("interaction_id"),
    legId: text("leg_id"),
    mediaSessionId: text("media_session_id"),
    recordingId: text("recording_id"),
    /**
     * A recording callback names a provider FILE, which is a SEGMENT (`rsg_`),
     * not the whole recording plan — `05` RP-8 maps the two separately, and a
     * recording spanning several files has nowhere else to put the second one.
     */
    recordingSegmentId: text("recording_segment_id"),
    forkId: text("fork_id"),
    attemptId: text("attempt_id"),
    agentSessionId: text("agent_session_id"),
    agentSessionGeneration: integer("agent_session_generation"),
    /** The admission row matched (ADM-3). **Absent means not admitted**, which is actionable. */
    admissionId: text("admission_id"),

    causingOperationId: text("causing_operation_id"),
    causingCommandId: text("causing_command_id"),
    causingSubmissionId: text("causing_submission_id"),
    generationsEchoed: jsonb("generations_echoed").$type<Record<string, number>>(),

    rawCause: text("raw_cause"),
    causeClass: text("cause_class"),
    completeness: text("completeness").notNull(), // 'observed' | 'inferred' | 'bounded' | 'unknown'
    inferredFrom: text("inferred_from"),
    /** A bound needs **two** real anchors; with one, the value is `unknown` (OBS-17). */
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
 * The adapter binding table: our id ↔ the provider's.
 *
 * ID-4 is why it is a table of its own and not a column on `legs`. Provider
 * identifiers — Twilio SIDs, ARI ids, AMI action ids, file names — MUST NOT
 * appear in engine state, the event log, projections, the API, MCP, webhooks or
 * the UI, *including as sequence scopes*. They live here and in the erasable
 * raw store, and nowhere else.
 */
export const adapterBindings = pgTable(
  "adapter_bindings",
  {
    id: text("id").primaryKey(),
    driver: text("driver").notNull(),
    ourId: text("our_id").notNull(),
    ourKind: text("our_kind").notNull(), // 'leg' | 'media_session' | 'recording' | 'recording_segment' | 'fork' | 'sequence_scope'
    providerId: text("provider_id").notNull(),
    /**
     * Which provider account (later, which node) this identifier belongs to. A
     * Twilio SID is unique within an account and this product runs a subaccount
     * per environment, so the account is part of the identity — provider
     * identity, which is why it stays in this table and never reaches an ACD id.
     */
    providerScope: text("provider_scope").notNull(),
    /** What created the binding, for correlating a late callback (`05` EX-17). */
    createdByCommandId: text("created_by_command_id"),
    createdByObservationId: text("created_by_observation_id"),
    /** OBS-9: a binding predating the inventory window is the only one a synthesised end may touch. */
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
 * The erasable raw store: every provider payload, kept by reference so that an
 * erasure request can delete the bytes without tearing holes in the event log
 * that points at them (`05` OB-13, §9.2).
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
