import { bigint, index, integer, jsonb, pgTable, text, timestamp } from "drizzle-orm/pg-core";
import { decisions } from "./engine";
import { tenants } from "./scope";

/**
 * An operation (`opr_`): one engine intention, which may need several commands
 * and several observations (`06` r2 OP-1).
 *
 * The distinction this table exists to keep is OP-4 against CMD-5: an
 * **operation** is `effected` when its declared effect observation arrives; a
 * **command** is `accepted` when the provider took the request. The ACD waits
 * for the first and never the second (CMD-6). An accepted command is not an
 * effected operation, and the day that distinction blurs is the day we report a
 * call as connected because Twilio returned 201.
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
    /** OP-3: the one observation type that means "this happened", at this operation's generations. */
    effectObservation: text("effect_observation").notNull(),
    state: text("state").notNull().default("planned"), // 'planned' | 'in_flight' | 'effected' | 'failed' | 'cancelled' | 'unresolved'
    /**
     * OP-2: missing this is an **operation failure** and the engine's problem.
     * It is never a reason for the executor to retry — the executor has no
     * opinion about deadlines it did not set.
     */
    effectDeadline: timestamp("effect_deadline", { withTimezone: true }).notNull(),
    failureReason: text("failure_reason"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    settledAt: timestamp("settled_at", { withTimezone: true }),
  },
  (t) => [index("operations_state_idx").on(t.state, t.effectDeadline)],
);

/**
 * A command (`cmd_`): one dispatchable request, committed in the same
 * transaction as the decision events that caused it (CMD-2).
 *
 * Every field of the intent envelope (CMD-1) is here, including the ones that
 * are usually null, because the envelope's rule is that every intent carries
 * every field and an optional field carries `null`. A missing column would
 * become a missing check at the fence.
 *
 * One exception, stated rather than hidden: `effectDeadline` lives on the
 * OPERATION, because that is what it bounds (OP-2) and several commands of one
 * operation share it. The dispatch projection joins it rather than dropping it
 * — an executor that cannot see it cannot arm the expected-observation timer.
 *
 * `desiredEffect` is still `jsonb`. It becomes the typed, driver-neutral verb
 * union when §3's seam operations land; until there are verbs to enumerate, a
 * union of one would be a guess about the rest.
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
     * FX-16: acquired in canonical order before the fence is evaluated at all.
     *
     * No default, here or on `resourceExpectations`: an empty conflict set is
     * not a command with nothing to lock, it is a command nobody classified,
     * and a default would make the unclassified form the easy one to write.
     */
    affectedResources: text("affected_resources").array().notNull(),
    /** REV-1: one `{resourceId, kind, revisionAtCommit, barrierSeq}` per affected resource. */
    resourceExpectations: jsonb("resource_expectations").$type<ResourceExpectation[]>().notNull(),

    fenceClass: text("fence_class").notNull(), // 'strict-revision' | 'epoch-only'
    leaderEpoch: integer("leader_epoch").notNull(),
    /**
     * Which decision transaction committed this command, and where it sat inside
     * it. The pair is the dispatch order EX-7 requires: `06` ID-9 forbids
     * ordering by id, and `createdAt` is identical to the microsecond for every
     * command of one transaction.
     */
    decisionSeq: bigint("decision_seq", { mode: "bigint" })
      .notNull()
      .references(() => decisions.seq, { onDelete: "restrict" }),
    decisionOrdinal: integer("decision_ordinal").notNull(),
    routingGeneration: integer("routing_generation"),
    agentSessionGeneration: integer("agent_session_generation"),
    campaignEpoch: integer("campaign_epoch"),
    claimId: text("claim_id"),
    /** §11's ledger entries this command consumes. Held or committed, or nothing is sent (FX-18). */
    reservationRefs: jsonb("reservation_refs").$type<ReservationRef[]>().notNull().default([]),
    /** Only on a customer-directed origination (§1.2). */
    attemptId: text("attempt_id"),
    /** `[M4]` required on an origination in a mode that needs a media-local deadline (§12). */
    deadlineTokenId: text("deadline_token_id"),
    /** `pol_` — required on **every** origination, including external transfers and callbacks. */
    policyRef: text("policy_ref"),
    dependsOn: jsonb("depends_on").$type<CommandDependency[]>().notNull().default([]),

    /** No dispatch after this; it says nothing about what the provider does after we did (ES-14). */
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
    desiredEffect: jsonb("desired_effect").$type<Record<string, unknown>>().notNull(),
    /** ES-1. `retryClass` is derived from this and the driver capability, never hand-set. */
    effectClass: text("effect_class").notNull(), // 'convergent' | 'generative-guarded' | 'generative-chargeable' | 'irreversible-external'
    /**
     * No default: RT-5 derives this from the ADAPTER'S MECHANISM, not the seam
     * verb, and the mechanisms needing `last-writer-unsafe` — recording capture
     * state, a redirect holding a leg in a session — are exactly the ones where
     * inheriting `ordinary` lets a late provider write revert a refusal (FX-13).
     */
    conflictClass: text("conflict_class").notNull(), // 'ordinary' | 'last-writer-unsafe'
    priority: text("priority").notNull().default("normal"), // 'normal' | 'preemptive'
    capabilityRefs: text("capability_refs").array().notNull().default([]),

    /** CMD-5's table. `submitted` is a local mark, not evidence of anything provider-side. */
    state: text("state").notNull().default("pending"), // 'pending' | 'submitted' | 'accepted' | 'failed' | 'uncertain' | 'cancelled' | 'unresolved'
    failureReason: text("failure_reason"),
    /** The executor lease that owns the dispatch (GEN-1 `executorEpoch`). */
    executorEpoch: integer("executor_epoch"),
    /** FX-12(2): dispatched below a raised barrier — outcome recorded, but it justifies nothing further. */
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
 * A submission (`sub_`): one dispatch attempt of one command, and the unit a
 * knowledge state attaches to (CMD-5).
 *
 * This table is r2's central correction. r1 keyed re-issue on whether a command
 * "reached `submitted`", which is unusable: the `submitted` mark is written
 * *before* sending, so every provider response — including a definitive 4xx —
 * necessarily arrives after it. Knowledge therefore lives here, per dispatch,
 * and a command inherits the **worst** knowledge state over its submissions
 * (ES-3). One unknown submission poisons the whole operation (ID-7).
 *
 * The row is written **before the request leaves the process**, which is what
 * makes the pre-dispatch local proof of ES-4(1) available at all: a durable
 * record with no dispatch is the only evidence we can ever hold that something
 * never left us.
 */
export const commandSubmissions = pgTable(
  "command_submissions",
  {
    id: text("id").primaryKey(), // sub_
    commandId: text("command_id").notNull().references(() => commands.id, { onDelete: "restrict" }),
    executorEpoch: integer("executor_epoch").notNull(),
    /** What we were about to send, hashed — enough to recognise this request in a provider's records. */
    requestFingerprint: text("request_fingerprint").notNull(),
    /**
     * Two timestamps, because CMD-5's pre-send record is written BEFORE the
     * request leaves and one column cannot mean both. `preSentAt` is when we
     * recorded the intention; `dispatchedAt` is when bytes actually went, and
     * stays null when the egress gate refused afterwards — which is ES-4
     * source 1, the only local proof we can hold. Note the converse is NOT
     * true: a null `dispatchedAt` proves nothing on its own, since a crash
     * between sending and writing looks identical.
     */
    preSentAt: timestamp("pre_send_at", { withTimezone: true }).notNull().defaultNow(),
    /**
     * ES-2. The default is the pessimistic one on purpose: anything we do not
     * positively know is `execution-unknown`, and `absent-now` is never
     * promoted to `never-executed` by a lookup, a timeout or elapsed time
     * (ES-5, ES-6, ES-14).
     */
    knowledgeState: text("knowledge_state").notNull().default("execution-unknown"), // 'absent-now' | 'never-executed' | 'execution-unknown'
    /** ES-4: which of the three sources produced a `never-executed`, where one did. */
    proofSource: text("proof_source"), // 'pre-dispatch-local' | 'provider-rejection' | 'duplicate-refusal'
    dispatchedAt: timestamp("dispatched_at", { withTimezone: true }),
    /** Null while the row is only a pre-send record — the state ES-4(1) reads. */
    respondedAt: timestamp("responded_at", { withTimezone: true }),
    responseClass: text("response_class"), // 'accepted' | 'rejected' | 'timeout' | 'error'
    rawResponseRef: text("raw_response_ref"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("command_submissions_command_idx").on(t.commandId)],
);

/**
 * The executor lease (FX-3): `active` → `stopping` → `stopped(proof)` → a new
 * process `active`.
 *
 * A standby MUST NOT become active without a **stop proof** for the previous
 * epoch, and `inFlightAtProof` is recorded rather than gating: FX-4 separates
 * the two questions an operator conflates — *will the old process send
 * anything more* (answered only by verified termination of that process
 * instance) and *what did its in-flight requests do* (answered only by
 * reconciliation, and often not at all). An ordinary crash therefore recovers
 * automatically with a nonzero in-flight count; an unreachable host does not
 * recover at all, and pages a person (ruling 17).
 *
 * `instanceIdentity` is PID **plus** process start time, or a container/task
 * instance id — never a bare PID, which is reused.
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
 * The engine's own lease (GEN-1 `leaderEpoch`): the single writer's authority,
 * fenced at decision commit and checked again by the executor before any send.
 * Separate from the executor lease because they are separate processes with
 * separate failure modes — the whole point of `00` §1's split.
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
 * The unresolved-execution record (ES-15): what we write when reconciliation
 * hit its SLO without discriminating.
 *
 * It is **never auto-closed by the passage of time** (ES-16). It appears on a
 * supervisor worklist, in compliance reporting and in billing reconciliation,
 * and it is closed by later evidence or by a named person. Closing it settles
 * the financial reservations; it does **not** release `leg-concurrency`, which
 * stays committed until termination or equivalent resource-specific proof
 * (`9C` A5).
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
    /** Each submission and its knowledge state, so the record says what we do and do not know. */
    submissions: jsonb("submissions").$type<UnresolvedSubmission[]>().notNull().default([]),
    reservationRefs: jsonb("reservation_refs").$type<ReservationRef[]>().notNull().default([]),
    evidence: jsonb("evidence").$type<UnresolvedEvidence[]>().notNull().default([]),
    knowledgeState: text("knowledge_state").notNull(),
    /** `pdr_` — the destination's personal-data reference, never the number. */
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
