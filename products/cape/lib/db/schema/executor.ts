import { bigint, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { decisions } from "./engine";
import { tenants } from "./scope";

/**
 * One engine intention, which may need several commands. An operation is `effected` when its declared effect is observed; a command is
 * `accepted` when the provider took the request. The engine waits for the first and never the second: a 201 from Twilio is not a connected call.
 */
export const operations = pgTable(
  "operations",
  {
    id: text("id").primaryKey(), // opr_
    // Composite `(clientId, tenantId)` and `(interactionId, tenantId)` foreign
    // keys in SQL: an operation may not name another tenant's interaction.
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    clientId: text("client_id"),
    interactionId: text("interaction_id"),
    kind: text("kind").notNull(),
    effectObservation: text("effect_observation").notNull(),
    state: text("state").notNull().default("planned"), // 'planned' | 'in_flight' | 'effected' | 'failed' | 'cancelled' | 'unresolved'
    /** Missing this is an operation failure and the engine's problem, never a reason for the executor to retry. */
    effectDeadline: timestamp("effect_deadline", { withTimezone: true }).notNull(),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [index("operations_state_idx").on(t.state, t.effectDeadline)],
);

/**
 * One dispatchable request, committed in the same transaction as the events that caused it. Every intent carries every field, null when
 * unused: a missing column would become a missing check at the fence. `effectDeadline` lives on the operation, which it bounds.
 */
export const commands = pgTable(
  "commands",
  {
    id: text("id").primaryKey(), // cmd_
    operationId: text("operation_id").notNull().references(() => operations.id, { onDelete: "restrict" }),
    // Composite scope keys in SQL, as on `operations`.
    tenantId: text("tenant_id").notNull().references(() => tenants.id, { onDelete: "restrict" }),
    clientId: text("client_id"),
    interactionId: text("interaction_id"),

    /** The primary serialisation key; also a member of `affectedResources`. */
    resourceId: text("resource_id").notNull(),
    /**
     * Acquired in canonical order before the fence is evaluated. No default, here or on `resourceExpectations`: an empty set is a command nobody
     * classified, and a default would make that the easy one to write.
     */
    affectedResources: text("affected_resources").array().notNull(),
    /** One `{resourceId, kind, revisionAtCommit, barrierSeq}` per affected resource. */
    resourceExpectations: jsonb("resource_expectations").$type<ResourceExpectation[]>().notNull(),

    fenceClass: text("fence_class").notNull(), // 'strict-revision' | 'epoch-only'
    leaderEpoch: integer("leader_epoch").notNull(),
    /**
     * The decision that committed this command and its place in it: the dispatch order. Neither the id nor `createdAt`
     * can order commands.
     */
    decisionSeq: bigint("decision_seq", { mode: "bigint" })
      .notNull()
      .references(() => decisions.seq, { onDelete: "restrict" }),
    decisionOrdinal: integer("decision_ordinal").notNull(),
    routingGeneration: integer("routing_generation"),
    agentSessionGeneration: integer("agent_session_generation"),
    campaignEpoch: integer("campaign_epoch"),
    claimId: text("claim_id"),
    /** Held or committed, or nothing is sent. */
    reservationRefs: jsonb("reservation_refs").$type<ReservationRef[]>().notNull().default([]),
    attemptId: text("attempt_id"),
    /** Required on an origination in a mode that needs a media-local deadline. */
    deadlineTokenId: text("deadline_token_id"),
    /** `pol_`: required on **every** origination, including external transfers and callbacks. */
    policyRef: text("policy_ref"),
    dependsOn: jsonb("depends_on").$type<CommandDependency[]>().notNull().default([]),

    /** No dispatch after this; it says nothing about what the provider does after we did. */
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
    desiredEffect: jsonb("desired_effect").$type<Record<string, unknown>>().notNull(),
    /** `retryClass` is derived from this and the driver capability, never hand-set. */
    effectClass: text("effect_class").notNull(), // 'convergent' | 'generative-guarded' | 'generative-chargeable' | 'irreversible-external'
    /**
     * No default: it derives from the adapter's mechanism, not the verb, and where `last-writer-unsafe` is needed (recording capture state, a
     * redirect), inheriting `ordinary` would let a late provider write revert a refusal.
     */
    conflictClass: text("conflict_class").notNull(), // 'ordinary' | 'last-writer-unsafe'
    priority: text("priority").notNull().default("normal"), // 'normal' | 'preemptive'
    capabilityRefs: text("capability_refs").array().notNull().default([]),

    /** `submitted` is a local mark, not evidence of anything provider-side. */
    state: text("state").notNull().default("pending"), // 'pending' | 'submitted' | 'accepted' | 'failed' | 'uncertain' | 'cancelled' | 'unresolved'
    failureReason: text("failure_reason"),
    /** The executor lease that owns the dispatch. */
    executorEpoch: integer("executor_epoch"),
    /** Dispatched below a raised barrier: outcome recorded, but it justifies nothing further. */
    quarantinedAt: timestamp("quarantined_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [
    index("commands_dispatch_idx").on(t.state, t.decisionSeq, t.decisionOrdinal),
    index("commands_resource_idx").on(t.resourceId, t.state),
    index("commands_operation_idx").on(t.operationId),
  ],
);

/**
 * One dispatch attempt of one command, and what a knowledge state attaches to. A command inherits the worst state over its submissions. The
 * row is written before the request leaves the process: a durable record with no dispatch is the only evidence we can hold that something
 * never left us.
 */
export const commandSubmissions = pgTable(
  "command_submissions",
  {
    id: text("id").primaryKey(), // sub_
    commandId: text("command_id").notNull().references(() => commands.id, { onDelete: "restrict" }),
    executorEpoch: integer("executor_epoch").notNull(),
    requestFingerprint: text("request_fingerprint").notNull(),
    /**
     * `preSentAt` is when we recorded the intention; `dispatchedAt` is when bytes went, null when the egress gate refused. A null `dispatchedAt`
     * proves nothing on its own: a crash between sending and writing looks identical.
     */
    preSentAt: timestamp("pre_send_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * Pessimistic on purpose: anything we do not positively know is `execution-unknown`, and `absent-now` is never promoted to `never-executed` by
     * a lookup, a timeout or elapsed time.
     */
    knowledgeState: text("knowledge_state").notNull().default("execution-unknown"), // 'absent-now' | 'never-executed' | 'execution-unknown'
    proofSource: text("proof_source"), // 'pre-dispatch-local' | 'provider-rejection' | 'duplicate-refusal'
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    /** Null while the row is only a pre-send record. */
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    responseClass: text("response_class"), // 'accepted' | 'rejected' | 'timeout' | 'error'
    rawResponseRef: text("raw_response_ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("command_submissions_command_idx").on(t.commandId)],
);

/**
 * A standby MUST NOT become active without a stop proof for the previous epoch: verified termination of that process instance. What its
 * in-flight requests did is a separate question, so `inFlightAtProof` is recorded and does not gate. An unreachable host does not recover by
 * itself; it pages a person. `instanceIdentity` is never a bare PID, which is reused.
 */
export const executorLeases = pgTable("executor_leases", {
  epoch: integer("epoch").primaryKey(),
  instanceIdentity: text("instance_identity").notNull(),
  state: text("state").notNull().default("active"), // 'active' | 'stopping' | 'stopped'
  stopProof: text("stop_proof"), // 'self-fenced' | 'process-instance-terminated' | 'egress-fenced' | 'credential-rotated'
  inFlightAtProof: integer("in_flight_at_proof"),
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
});

/**
 * The single writer's authority, fenced at decision commit and checked again by the executor before any send. Separate from the executor
 * lease: separate processes with separate failure modes.
 */
export const engineLeases = pgTable("engine_leases", {
  epoch: integer("epoch").primaryKey(),
  instanceIdentity: text("instance_identity").notNull(),
  state: text("state").notNull().default("active"), // 'active' | 'stopped'
  heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }).notNull().defaultNow(),
  startedAt: timestamp("started_at", { withTimezone: true }).notNull().defaultNow(),
  stoppedAt: timestamp("stopped_at", { withTimezone: true }),
});

/**
 * Written when reconciliation ran out of time without an answer. Never auto-closed by the passage of time: only by later evidence or a named
 * person. Closing it settles the financial reservations but does not release `leg-concurrency`, which needs proof the leg ended.
 */
export const unresolvedExecutions = pgTable(
  "unresolved_executions",
  {
    id: text("id").primaryKey(),
    commandId: text("command_id").notNull().references(() => commands.id, { onDelete: "restrict" }),
    operationId: text("operation_id").notNull().references(() => operations.id, { onDelete: "restrict" }),
    attemptId: text("attempt_id"),
    interactionId: text("interaction_id"),
    resourceId: text("resource_id").notNull(),
    effectClass: text("effect_class").notNull(),
    chargeable: text("chargeable").notNull(), // 'yes' | 'no'
    submissions: jsonb("submissions").$type<UnresolvedSubmission[]>().notNull().default([]),
    reservationRefs: jsonb("reservation_refs").$type<ReservationRef[]>().notNull().default([]),
    evidence: jsonb("evidence").$type<UnresolvedEvidence[]>().notNull().default([]),
    knowledgeState: text("knowledge_state").notNull(),
    /** `pdr_`: the destination's personal-data reference, never the number. */
    subjectRef: text("subject_ref"),
    disposition: text("disposition").notNull().default("open"), // 'open' | 'closed-by-evidence' | 'closed-by-operator' | 'closed-by-policy'
    acknowledgedBy: text("acknowledged_by"),
    acknowledgedAt: timestamp("acknowledged_at", { withTimezone: true }),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull(),
    lastEvidenceAt: timestamp("last_evidence_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("unresolved_executions_open_idx").on(t.disposition, t.submittedAt)],
);

export interface ResourceExpectation {
  resourceId: string;
  kind: string;
  revisionAtCommit: number;
  barrierSeq: number;
}

export interface ReservationRef {
  reservationId: string;
  class: string;
  scopeKey: string;
  amount: number;
  state: "held" | "committed" | "released";
}

export interface CommandDependency {
  id: string;
  mode: "after-accepted" | "after-effected";
}

export interface UnresolvedSubmission {
  submissionId: string;
  knowledgeState: string;
  dispatchedAt: string | null;
}

export interface UnresolvedEvidence {
  source: string;
  lookupKind: string;
  result: string;
  at: string;
  knowledgeStateProduced: string;
}
