import { beforeEach, describe, expect, it } from "vitest";
import { sql } from "@/lib/db/client";
import { newId } from "@/lib/ids";
import { resetDb } from "@/lib/test/db";

/**
 * The boundary contract, as the database enforces it.
 *
 * Every assertion here corresponds to a rule in `06` r2 that is cheap to state
 * and expensive to discover: each describes a row a correct engine would never
 * write and an incorrect one writes silently. A CHECK constraint turns "we must
 * remember" into "the insert fails", which is the only version that survives a
 * year of changes by people who have not read the spec.
 *
 * What this file cannot do, and does not claim: prove that the values are
 * *true*. SQL can refuse a `never-executed` with no named proof; only the
 * executor can establish that the proof is real. Cross-row rules (one
 * expectation naming each affected resource, a token consumed exactly once)
 * live in transactions, and their tests live beside the code that runs them.
 */
beforeEach(resetDb);

/** A tenant, its client, and an interaction inside both. */
async function aScope(): Promise<{ tenantId: string; clientId: string; interactionId: string }> {
  const tenantId = newId("tnt");
  const clientId = newId("cli");
  const interactionId = newId("int");
  await sql`INSERT INTO tenants (id, name) VALUES (${tenantId}, 'Test')`;
  await sql`INSERT INTO clients (id, tenant_id, name) VALUES (${clientId}, ${tenantId}, 'Client')`;
  await sql`INSERT INTO interactions (id, tenant_id, client_id, direction)
            VALUES (${interactionId}, ${tenantId}, ${clientId}, 'inbound')`;
  return { tenantId, clientId, interactionId };
}

/** The decision `seq`, as the string postgres.js hands back — never re-typed to bigint, which its parameter types refuse. */
async function aDecision(leaderEpoch = 1): Promise<string> {
  const [row] = await sql<{ seq: string }[]>`
    INSERT INTO decisions (id, leader_epoch) VALUES (${newId("cmd")}, ${leaderEpoch}) RETURNING seq`;
  return String(row.seq);
}

/** A valid chargeable origination intent: the fixture is a command that would really dispatch. */
async function aCommand(
  overrides: { primary?: string; affected?: string[]; expectations?: unknown[] } = {},
): Promise<string> {
  const { tenantId, clientId, interactionId } = await aScope();
  const decisionSeq = await aDecision();
  const operationId = newId("opr");
  const commandId = newId("cmd");
  // Caller-controlled, so a test about the expectation MAPPING cannot pass by
  // tripping the primary-membership check on an id the fixture invented.
  const legId = overrides.primary ?? newId("leg");
  const affected = overrides.affected ?? [legId];
  const expectations =
    overrides.expectations ??
    affected.map((resourceId) => ({ resourceId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 }));

  await sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
            VALUES (${operationId}, ${tenantId}, ${clientId}, ${interactionId}, 'originate', 'leg.answered',
                    now() + interval '30 seconds')`;
  await sql`INSERT INTO commands
              (id, operation_id, tenant_id, client_id, interaction_id, resource_id, affected_resources,
               resource_expectations, fence_class, leader_epoch, decision_seq, decision_ordinal,
               policy_ref, deadline, desired_effect, effect_class, conflict_class)
            VALUES
              (${commandId}, ${operationId}, ${tenantId}, ${clientId}, ${interactionId}, ${legId},
               ${affected}, ${JSON.stringify(expectations)}::jsonb, 'strict-revision', 1, ${decisionSeq}, 0,
               ${newId("pol")}, now() + interval '30 seconds', '{"verb":"originate"}'::jsonb,
               'generative-chargeable', 'ordinary')`;
  return commandId;
}

describe("execution safety (06 r2 §4)", () => {
  it("refuses a `never-executed` submission that names no proof", async () => {
    const commandId = await aCommand();
    // ES-4: `never-executed` has exactly three sources — a pre-dispatch local
    // proof, a definitive provider rejection, or a provider-enforced duplicate
    // refusal. A claim with no source is the failure this section exists to
    // prevent: it is how "we timed out, so it probably didn't happen" becomes
    // evidence, and how a person gets dialled twice.
    await expect(
      sql`INSERT INTO command_submissions (id, command_id, executor_epoch, request_fingerprint, knowledge_state)
          VALUES (${newId("sub")}, ${commandId}, 1, 'abc', 'never-executed')`,
    ).rejects.toThrow(/never_executed_needs_proof/);
  });

  it("accepts a `never-executed` submission that names one", async () => {
    const commandId = await aCommand();
    await sql`INSERT INTO command_submissions
                (id, command_id, executor_epoch, request_fingerprint, knowledge_state, proof_source)
              VALUES (${newId("sub")}, ${commandId}, 1, 'abc', 'never-executed', 'pre-dispatch-local')`;
    const [row] = await sql<{ knowledge_state: string }[]>`SELECT knowledge_state FROM command_submissions`;
    expect(row.knowledge_state).toBe("never-executed");
  });

  it("refuses a pre-dispatch proof on a submission that was dispatched", async () => {
    // ES-4 source 1 IS "it never left our process". A row carrying both that
    // proof and a dispatch timestamp claims both halves of a contradiction.
    const commandId = await aCommand();
    await expect(
      sql`INSERT INTO command_submissions
            (id, command_id, executor_epoch, request_fingerprint, knowledge_state, proof_source, dispatched_at)
          VALUES (${newId("sub")}, ${commandId}, 1, 'abc', 'never-executed', 'pre-dispatch-local', now())`,
    ).rejects.toThrow(/pre_dispatch_proof_never_dispatched/);
  });

  it("accepts a transport error that never reached the provider", async () => {
    // A TLS or connection failure before any request byte leaves has a response
    // class and NO dispatch time, and its knowledge state stays
    // `execution-unknown`. Requiring a dispatch time for every response would
    // make the honest case unrepresentable (ES-2).
    const commandId = await aCommand();
    await sql`INSERT INTO command_submissions
                (id, command_id, executor_epoch, request_fingerprint, response_class, responded_at)
              VALUES (${newId("sub")}, ${commandId}, 1, 'abc', 'error', now())`;
    const [row] = await sql<{ knowledge_state: string; dispatched_at: string | null }[]>`
      SELECT knowledge_state, dispatched_at FROM command_submissions`;
    expect(row).toMatchObject({ knowledge_state: "execution-unknown", dispatched_at: null });
  });

  it("refuses a provider acceptance with no dispatch at all", async () => {
    const commandId = await aCommand();
    await expect(
      sql`INSERT INTO command_submissions
            (id, command_id, executor_epoch, request_fingerprint, response_class)
          VALUES (${newId("sub")}, ${commandId}, 1, 'abc', 'accepted')`,
    ).rejects.toThrow(/provider_response_implies_dispatch/);
  });

  it("refuses a submission the provider accepted and that created nothing", async () => {
    const commandId = await aCommand();
    await expect(
      sql`INSERT INTO command_submissions
            (id, command_id, executor_epoch, request_fingerprint, knowledge_state, proof_source, response_class)
          VALUES (${newId("sub")}, ${commandId}, 1, 'abc', 'never-executed', 'provider-rejection', 'accepted')`,
    ).rejects.toThrow(/accepted_is_not_never_executed/);
  });

  it("defaults an un-stated submission to `execution-unknown`, not to absence", async () => {
    // ES-2: `execution-unknown` is *the default*. A submission row that says
    // nothing must not read as "nothing happened".
    const commandId = await aCommand();
    await sql`INSERT INTO command_submissions (id, command_id, executor_epoch, request_fingerprint)
              VALUES (${newId("sub")}, ${commandId}, 1, 'abc')`;
    const [row] = await sql<{ knowledge_state: string }[]>`SELECT knowledge_state FROM command_submissions`;
    expect(row.knowledge_state).toBe("execution-unknown");
  });
});

describe("the command intent (06 r2 CMD-1, REV-1)", () => {
  it("refuses an empty conflict set", async () => {
    // A command that locks nothing is not a command with nothing to lock; it is
    // one nobody classified, and the fence has nothing to hold.
    await expect(aCommand({ affected: [], expectations: [] })).rejects.toThrow(
      /conflict_set_valid|commands_primary_is_affected/,
    );
  });

  it("refuses a conflict set that excludes the resource being mutated", async () => {
    // CMD-1: the primary resource is the serialisation key and MUST be a member.
    await expect(aCommand({ affected: [newId("leg")] })).rejects.toThrow(/commands_primary_is_affected/);
  });

  it("refuses one expectation for two affected resources", async () => {
    // REV-1 is one expectation PER affected resource. Two resources and one
    // expectation means the fence silently checks half the conflict set.
    const legId = newId("leg");
    const sessionId = newId("med");
    await expect(
      aCommand({
        primary: legId,
        affected: [legId, sessionId],
        expectations: [{ resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 }],
      }),
    ).rejects.toThrow(/conflict_set_valid/);
  });

  it("refuses a NULL in the conflict set", async () => {
    // `resource_id = ANY(ARRAY[NULL])` is NULL, and a CHECK accepts NULL — so
    // this passed a naive membership test while naming nothing at all.
    const legId = newId("leg");
    await expect(
      aCommand({
        primary: legId,
        affected: [null as unknown as string],
        expectations: [{ resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 }],
      }),
    ).rejects.toThrow(/conflict_set_valid|commands_primary_is_affected/);
  });

  it("refuses a duplicated resource in the conflict set", async () => {
    // Duplicates make a count agree while the mapping does not.
    const legId = newId("leg");
    await expect(
      aCommand({
        primary: legId,
        affected: [legId, legId],
        expectations: [
          { resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 },
          { resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 },
        ],
      }),
    ).rejects.toThrow(/conflict_set_valid/);
  });

  it("refuses expectations that name a different resource", async () => {
    // The right COUNT of expectations, for the wrong resources. A cardinality
    // check alone cannot see this.
    const legId = newId("leg");
    await expect(
      aCommand({
        primary: legId,
        affected: [legId],
        expectations: [{ resourceId: newId("med"), kind: "leg", revisionAtCommit: 1, barrierSeq: 0 }],
      }),
    ).rejects.toThrow(/conflict_set_valid/);
  });

  it("refuses an expectation missing its counters", async () => {
    const legId = newId("leg");
    await expect(
      aCommand({ primary: legId, affected: [legId], expectations: [{ resourceId: legId, kind: "leg" }] }),
    ).rejects.toThrow(/conflict_set_valid/);
  });

  it("refuses expectations whose fields are present but not the right type", async () => {
    // Presence is not type: `->> 'x' IS NOT NULL` is satisfied by a kind of
    // "banana" and a barrier of "oops" as happily as by real values, and
    // malformed fence data then reaches the executor.
    const legId = newId("leg");
    const bad: unknown[] = [
      { resourceId: legId, kind: "banana", revisionAtCommit: 1, barrierSeq: 0 },
      { resourceId: legId, kind: "leg", revisionAtCommit: -1, barrierSeq: 0 },
      { resourceId: legId, kind: "leg", revisionAtCommit: 1.5, barrierSeq: 0 },
      { resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: "oops" },
      { resourceId: legId, kind: "leg", revisionAtCommit: "1", barrierSeq: 0 },
      { resourceId: { nested: true }, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 },
    ];
    for (const expectation of bad) {
      await expect(
        aCommand({ primary: legId, affected: [legId], expectations: [expectation] }),
      ).rejects.toThrow();
    }
  });

  it("refuses a command whose scope is not its operation's", async () => {
    // Two valid pairs can still be a wrong pair of pairs: the command names an
    // interaction its operation is not about. A composite key cannot see it,
    // because MATCH SIMPLE skips the check as soon as a column is NULL.
    const { tenantId, clientId, interactionId } = await aScope();
    const other = newId("int");
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction)
              VALUES (${other}, ${tenantId}, ${clientId}, 'inbound')`;
    const decisionSeq = await aDecision();
    const operationId = newId("opr");
    const legId = newId("leg");
    const expectations = JSON.stringify([
      { resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 },
    ]);
    await sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
              VALUES (${operationId}, ${tenantId}, ${clientId}, ${interactionId}, 'originate', 'leg.answered',
                      now() + interval '30 seconds')`;
    const insert = (interaction: string | null) => sql`INSERT INTO commands
        (id, operation_id, tenant_id, client_id, interaction_id, resource_id, affected_resources,
         resource_expectations, fence_class, leader_epoch, decision_seq, decision_ordinal,
         policy_ref, deadline, desired_effect, effect_class, conflict_class)
      VALUES
        (${newId("cmd")}, ${operationId}, ${tenantId}, ${clientId}, ${interaction}, ${legId},
         ${[legId]}, ${expectations}::jsonb,
         'strict-revision', 1, ${decisionSeq}, 0, ${newId("pol")}, now() + interval '30 seconds',
         '{"verb":"originate"}'::jsonb, 'generative-chargeable', 'ordinary')`;
    // A different interaction of the same client.
    await expect(insert(other)).rejects.toThrow(/is not operation/);
    // And the null case, which is what MATCH SIMPLE would have let through.
    await expect(insert(null)).rejects.toThrow(/is not operation/);
  });
});

describe("executor fencing (06 r2 §5)", () => {
  it("reads the real lease table, not one a session planted in its path", async () => {
    // An unqualified relation name resolves through `search_path`, which puts
    // the session's TEMPORARY schema first. A temp table of the same name would
    // make the trigger's `max(epoch)` read NULL, and any epoch look fresh.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (5, 'pid-1@t0')`;
    await sql`UPDATE executor_leases
              SET state = 'stopped', stop_proof = 'self-fenced', in_flight_at_proof = 0, stopped_at = now()
              WHERE epoch = 5`;
    await sql`CREATE TEMPORARY TABLE executor_leases (epoch integer)`;
    try {
      await expect(
        sql`INSERT INTO public.executor_leases (epoch, instance_identity) VALUES (3, 'pid-2@t1')`,
      ).rejects.toThrow(/not above the highest granted/);
    } finally {
      await sql`DROP TABLE pg_temp.executor_leases`;
    }
  });

  it("permits only one live executor lease", async () => {
    // FX-5: the standby's obligation is its own — it sends nothing without a
    // stop proof. Two live rows is the state in which two processes both
    // believe they may dial.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(
      sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (2, 'pid-2@t1')`,
    ).rejects.toThrow(/executor_leases_one_live_idx/);
  });

  it("refuses a takeover from a lease that is merely `stopping`", async () => {
    // The hole a naive "one active" index leaves, and the exact handover FX-3
    // forbids: move the incumbent to `stopping` — which proves nothing, since
    // it may still be sending — and start a second sender beside it.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await sql`UPDATE executor_leases SET state = 'stopping' WHERE epoch = 1`;
    await expect(
      sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (2, 'pid-2@t1')`,
    ).rejects.toThrow(/executor_leases_one_live_idx/);
  });

  it("refuses to grant an epoch from a stale snapshot", async () => {
    // The advisory lock serialises grants; it does not refresh a snapshot.
    // Under REPEATABLE READ the max query still reads what this transaction saw
    // before it waited, so a grant that committed and stopped meanwhile is
    // invisible and a LOWER epoch looks free. The primitive is
    // Read-Committed-only and says so rather than trusting the server default.
    await expect(
      sql.begin(async (tx) => {
        await tx`SET TRANSACTION ISOLATION LEVEL REPEATABLE READ`;
        await tx`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
      }),
    ).rejects.toThrow(/only be granted at READ COMMITTED/);
  });

  it("refuses to stop a lease without naming the proof", async () => {
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(
      sql`UPDATE executor_leases SET state = 'stopped', stopped_at = now() WHERE epoch = 1`,
    ).rejects.toThrow(/stopped_needs_proof/);
  });

  it("refuses a self-fenced proof that never counted what was in flight", async () => {
    // `in_flight_at_proof = NULL` makes `= 0` evaluate to NULL, which a CHECK
    // accepts. "We did not count" would then satisfy a proof whose entire
    // content is that the count was zero.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(
      sql`UPDATE executor_leases
          SET state = 'stopped', stop_proof = 'self-fenced', stopped_at = now()
          WHERE epoch = 1`,
    ).rejects.toThrow(/self_fenced_is_drained/);
  });

  it("refuses to delete a lease and start again", async () => {
    // Otherwise: delete the live lease, insert a new active one, and the slot
    // is free without anything having stopped.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(sql`DELETE FROM executor_leases WHERE epoch = 1`).rejects.toThrow(/history, not scratch space/);
  });

  it("refuses to resurrect a stopped lease", async () => {
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await sql`UPDATE executor_leases
              SET state = 'stopped', stop_proof = 'self-fenced', in_flight_at_proof = 0, stopped_at = now()
              WHERE epoch = 1`;
    await expect(
      sql`UPDATE executor_leases SET state = 'active', stop_proof = NULL WHERE epoch = 1`,
    ).rejects.toThrow(/cannot be resurrected/);
  });

  it("refuses to rewrite a live lease's identity in place", async () => {
    // The slot stays unique while its owner silently changes.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(
      sql`UPDATE executor_leases SET instance_identity = 'pid-9@t9' WHERE epoch = 1`,
    ).rejects.toThrow(/immutable/);
  });

  it("refuses to reuse or go back below a granted epoch", async () => {
    // An epoch that can be replayed is not a fence (GEN-1).
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (5, 'pid-1@t0')`;
    await sql`UPDATE executor_leases
              SET state = 'stopped', stop_proof = 'process-instance-terminated', in_flight_at_proof = 2, stopped_at = now()
              WHERE epoch = 5`;
    await expect(
      sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (3, 'pid-2@t1')`,
    ).rejects.toThrow(/not above the highest granted/);
  });

  it("refuses a self-fenced proof with requests still in flight", async () => {
    // FX-3 proof 1 MEANS drained — "zero by construction". Nonzero in flight is
    // proof 2's case (verified process-instance termination), not a weaker
    // version of proof 1.
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(
      sql`UPDATE executor_leases
          SET state = 'stopped', stop_proof = 'self-fenced', in_flight_at_proof = 3, stopped_at = now()
          WHERE epoch = 1`,
    ).rejects.toThrow(/self_fenced_is_drained/);
  });

  it("lets a proven stop hand over to the next epoch, in flight or not", async () => {
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    // FX-4: the in-flight count is recorded, never a gate. An ordinary crash
    // with requests in flight still recovers — that is ruling 17's promise.
    await sql`UPDATE executor_leases
              SET state = 'stopped', stop_proof = 'process-instance-terminated', in_flight_at_proof = 3, stopped_at = now()
              WHERE epoch = 1`;
    await sql`INSERT INTO executor_leases (epoch, instance_identity) VALUES (2, 'pid-2@t1')`;
    const [{ live }] = await sql<{ live: number }[]>`
      SELECT count(*)::int AS live FROM executor_leases WHERE state IN ('active', 'stopping')`;
    expect(live).toBe(1);
  });

  it("permits only one active engine lease", async () => {
    // `00` §1.3: the call engine is the single writer.
    await sql`INSERT INTO engine_leases (epoch, instance_identity) VALUES (1, 'pid-1@t0')`;
    await expect(
      sql`INSERT INTO engine_leases (epoch, instance_identity) VALUES (2, 'pid-2@t1')`,
    ).rejects.toThrow(/engine_leases_one_active_idx/);
  });
});

describe("scope (06 r2 FX-18)", () => {
  it("refuses an agent leg whose session belongs to another tenant", async () => {
    // Two independent references accept this happily: the interaction is
    // tenant A's, the agent session is tenant B's, and every field is
    // individually valid. Tenant equality only — one agent legitimately serves
    // several clients inside a tenant (FX-18, Session authority).
    const a = await aScope();
    const b = await aScope();
    const userId = newId("usr");
    const sessionOfB = newId("ses");
    await sql`INSERT INTO users (id, email, name) VALUES (${userId}, 'b@example.com', 'B')`;
    await sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation)
              VALUES (${sessionOfB}, ${b.tenantId}, ${userId}, 1)`;
    await expect(
      sql`INSERT INTO legs (id, interaction_id, tenant_id, role, agent_session_id)
          VALUES (${newId("leg")}, ${a.interactionId}, ${a.tenantId}, 'agent', ${sessionOfB})`,
    ).rejects.toThrow(/legs_agent_in_tenant_fk/);
  });

  it("refuses to move a committed intent's scope out from under its commands", async () => {
    // The scope triggers validate a CHILD write and cannot see a PARENT moving.
    // Change the operation's interaction and its commands silently disagree —
    // discovered later, when a routine state update fails for a change it did
    // not make. An intent records a decision that was taken; a different scope
    // is a different intent.
    const { tenantId, clientId, interactionId } = await aScope();
    const other = newId("int");
    await sql`INSERT INTO interactions (id, tenant_id, client_id, direction)
              VALUES (${other}, ${tenantId}, ${clientId}, 'inbound')`;
    const operationId = newId("opr");
    await sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
              VALUES (${operationId}, ${tenantId}, ${clientId}, ${interactionId}, 'originate', 'leg.answered',
                      now() + interval '30 seconds')`;
    await expect(
      sql`UPDATE operations SET interaction_id = ${other} WHERE id = ${operationId}`,
    ).rejects.toThrow(/scope its decision was taken in/);
    // Lifecycle still moves, which is the only thing anything legitimately updates.
    await sql`UPDATE operations SET state = 'in_flight' WHERE id = ${operationId}`;
    const [row] = await sql<{ state: string }[]>`SELECT state FROM operations WHERE id = ${operationId}`;
    expect(row.state).toBe("in_flight");
  });

  it("refuses to re-parent a command onto an identically scoped operation", async () => {
    // Freezing the scope is not enough: two operations can share a tenant,
    // client and interaction, so re-parenting between them passes every scope
    // check while moving the command's submissions to an operation they were
    // never dispatched for. ID-7 is explicit that a re-issue mints new ids
    // rather than rewriting a row — which only means anything while "its
    // operation" is a fixed fact.
    const { tenantId, clientId, interactionId } = await aScope();
    const decisionSeq = await aDecision();
    const legId = newId("leg");
    const commandId = newId("cmd");
    const expectations = JSON.stringify([
      { resourceId: legId, kind: "leg", revisionAtCommit: 1, barrierSeq: 0 },
    ]);
    const operationIds = [newId("opr"), newId("opr")];
    for (const id of operationIds) {
      await sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
                VALUES (${id}, ${tenantId}, ${clientId}, ${interactionId}, 'originate', 'leg.answered',
                        now() + interval '30 seconds')`;
    }
    await sql`INSERT INTO commands
        (id, operation_id, tenant_id, client_id, interaction_id, resource_id, affected_resources,
         resource_expectations, fence_class, leader_epoch, decision_seq, decision_ordinal,
         policy_ref, deadline, desired_effect, effect_class, conflict_class)
      VALUES
        (${commandId}, ${operationIds[0]!}, ${tenantId}, ${clientId}, ${interactionId}, ${legId},
         ${[legId]}, ${expectations}::jsonb, 'strict-revision', 1, ${decisionSeq}, 0,
         ${newId("pol")}, now() + interval '30 seconds', '{"verb":"originate"}'::jsonb,
         'generative-chargeable', 'ordinary')`;
    await expect(
      sql`UPDATE commands SET operation_id = ${operationIds[1]!} WHERE id = ${commandId}`,
    ).rejects.toThrow(/a re-issue is a new command/);
    await expect(
      sql`UPDATE commands SET id = ${newId("cmd")} WHERE id = ${commandId}`,
    ).rejects.toThrow(/cannot become a different row/);
    // The executor's own lifecycle writes are untouched.
    await sql`UPDATE commands SET state = 'submitted', executor_epoch = 1 WHERE id = ${commandId}`;
    const [row] = await sql<{ state: string }[]>`SELECT state FROM commands WHERE id = ${commandId}`;
    expect(row.state).toBe("submitted");
  });

  it("refuses a client filed under a tenant that does not own it", async () => {
    // Two independent foreign keys accept this pair happily. It is one query
    // away from one BPO's calls appearing in another's report.
    const other = newId("tnt");
    const { clientId } = await aScope();
    await sql`INSERT INTO tenants (id, name) VALUES (${other}, 'Other')`;
    await expect(
      sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label)
          VALUES (${newId("cli")}, '+27115550100', ${other}, ${clientId}, 'Main')`,
    ).rejects.toThrow(/numbers_client_in_tenant_fk/);
  });

  it("refuses an interaction whose client belongs to another tenant", async () => {
    const other = newId("tnt");
    const { clientId } = await aScope();
    await sql`INSERT INTO tenants (id, name) VALUES (${other}, 'Other')`;
    await expect(
      sql`INSERT INTO interactions (id, tenant_id, client_id, direction)
          VALUES (${newId("int")}, ${other}, ${clientId}, 'inbound')`,
    ).rejects.toThrow(/interactions_client_in_tenant_fk/);
  });

  it("refuses a join token naming a media session from another interaction", async () => {
    const a = await aScope();
    const b = await aScope();
    const sessionOfB = newId("med");
    const userId = newId("usr");
    const agentSessionId = newId("ses");
    await sql`INSERT INTO media_sessions (id, interaction_id, kind)
              VALUES (${sessionOfB}, ${b.interactionId}, 'main-customer')`;
    await sql`INSERT INTO users (id, email, name) VALUES (${userId}, 'a@example.com', 'A')`;
    await sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation)
              VALUES (${agentSessionId}, ${a.tenantId}, ${userId}, 1)`;
    await expect(
      sql`INSERT INTO join_tokens
            (id, token_hash, interaction_id, media_session_id, tenant_id, agent_session_id,
             agent_session_generation, routing_generation, expires_at)
          VALUES (${newId("jtk")}, 'hash', ${a.interactionId}, ${sessionOfB}, ${a.tenantId}, ${agentSessionId}, 1, 1,
                  now() + interval '60 seconds')`,
    ).rejects.toThrow(/join_tokens_session_in_interaction_fk/);
  });
});

describe("admission (06 r2 ADM-1)", () => {
  it("refuses a second live decision for the same member", async () => {
    // ADM-1 calls this table the single authority. An authority holding
    // `admitted` and `refused` for one member at once is not one — it is a coin
    // toss decided by whichever query sorts first.
    const { interactionId, tenantId, clientId } = await aScope();
    const sessionId = newId("med");
    const legId = newId("leg");
    const operationId = newId("opr");
    await sql`INSERT INTO media_sessions (id, interaction_id, kind) VALUES (${sessionId}, ${interactionId}, 'main-customer')`;
    await sql`INSERT INTO legs (id, interaction_id, tenant_id, role) VALUES (${legId}, ${interactionId}, ${tenantId}, 'agent')`;
    await sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
              VALUES (${operationId}, ${tenantId}, ${clientId}, ${interactionId}, 'join', 'member.joined',
                      now() + interval '30 seconds')`;
    await sql`INSERT INTO admissions
                (id, interaction_id, media_session_id, leg_id, operation_id, routing_generation, role, state)
              VALUES (${newId("adm")}, ${interactionId}, ${sessionId}, ${legId}, ${operationId}, 1, 'agent', 'admitted')`;
    // The counterexample that matters: a REFUSED row beside the admitted one,
    // naming the same member and generations. A refusal is a decision, so
    // excluding it from the index would leave the ambiguity ADM-1 rules out.
    await expect(
      sql`INSERT INTO admissions
            (id, interaction_id, media_session_id, leg_id, operation_id, routing_generation, role, state)
          VALUES (${newId("adm")}, ${interactionId}, ${sessionId}, ${legId}, ${operationId}, 1, 'agent', 'refused')`,
    ).rejects.toThrow(/admissions_one_per/);
  });

  it("refuses an admission for an operation that does not exist", async () => {
    const { interactionId } = await aScope();
    const sessionId = newId("med");
    await sql`INSERT INTO media_sessions (id, interaction_id, kind) VALUES (${sessionId}, ${interactionId}, 'main-customer')`;
    await expect(
      sql`INSERT INTO admissions (id, interaction_id, media_session_id, operation_id, routing_generation, role)
          VALUES (${newId("adm")}, ${interactionId}, ${sessionId}, ${newId("opr")}, 1, 'external')`,
    ).rejects.toThrow(/admissions_operation_in_interaction_fk/);
  });

  it("lets one operation admit two members into one session", async () => {
    // OP-1: one operation, several commands — a connect plan legitimately
    // admits the agent leg and the customer leg under a single `opr_`. An
    // operation-wide uniqueness key would make the second admission unstorable.
    const { interactionId, tenantId, clientId } = await aScope();
    const sessionId = newId("med");
    const operationId = newId("opr");
    await sql`INSERT INTO media_sessions (id, interaction_id, kind) VALUES (${sessionId}, ${interactionId}, 'main-customer')`;
    await sql`INSERT INTO operations (id, tenant_id, client_id, interaction_id, kind, effect_observation, effect_deadline)
              VALUES (${operationId}, ${tenantId}, ${clientId}, ${interactionId}, 'connect', 'member.joined',
                      now() + interval '30 seconds')`;
    for (const role of ["agent", "customer"]) {
      const legId = newId("leg");
      await sql`INSERT INTO legs (id, interaction_id, tenant_id, role) VALUES (${legId}, ${interactionId}, ${tenantId}, ${role})`;
      await sql`INSERT INTO admissions
                  (id, interaction_id, media_session_id, leg_id, operation_id, routing_generation, role, state)
                VALUES (${newId("adm")}, ${interactionId}, ${sessionId}, ${legId}, ${operationId}, 1, ${role}, 'admitted')`;
    }
    const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int FROM admissions`;
    expect(count).toBe(2);
  });

  it("carries the four session purposes, including outbound-prejoin", async () => {
    // `outbound-prejoin` is the agent-first topology profile A can never record
    // (RP-3). Without the value the E4/C7 tests would mislabel the session they
    // exist to characterise.
    const { interactionId } = await aScope();
    for (const kind of ["main-customer", "consult-internal", "supervisor-only", "outbound-prejoin"]) {
      await sql`INSERT INTO media_sessions (id, interaction_id, kind) VALUES (${newId("med")}, ${interactionId}, ${kind})`;
    }
    const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int FROM media_sessions`;
    expect(count).toBe(4);
    await expect(
      sql`INSERT INTO media_sessions (id, interaction_id, kind) VALUES (${newId("med")}, ${interactionId}, 'main')`,
    ).rejects.toThrow(/media_sessions_kind_check/);
  });
});

describe("the observation envelope (06 r2 §6)", () => {
  interface ObservationOverrides {
    ownershipState?: string;
    tenantId?: string | null;
    clientId?: string | null;
    appliedAt?: string | null;
    timingQuality?: string;
    errorBoundMs?: number | null;
    completeness?: string;
    boundEarliest?: string | null;
    boundLatest?: string | null;
  }

  function observation(o: ObservationOverrides = {}) {
    return sql`INSERT INTO observations
        (id, ownership_state, tenant_id, client_id, adapter_connection_id, adapter_connection_generation,
         receive_ordinal, type, received_at, applied_at, timing_quality, error_bound_ms, clock_quality,
         completeness, bound_earliest, bound_latest, source, raw_payload_ref)
      VALUES
        (${newId("obs")}, ${o.ownershipState ?? "unattributed"}, ${o.tenantId ?? null}, ${o.clientId ?? null},
         ${newId("acn")}, 1, 1, 'leg.answered', now(), ${o.appliedAt ?? null},
         ${o.timingQuality ?? "provider-asserted"}, ${o.errorBoundMs ?? null}, 'synced',
         ${o.completeness ?? "observed"}, ${o.boundEarliest ?? null}, ${o.boundLatest ?? null},
         'provider-event', ${newId("raw")})`;
  }

  it("refuses a scope on an unattributed observation", async () => {
    // OBS-2/OBS-3: an adapter must not guess a tenant, and an unattributed
    // observation must reach no tenant's state. A row that is both
    // `unattributed` and scoped is the guess, written down.
    const { tenantId, clientId } = await aScope();
    await expect(observation({ tenantId, clientId })).rejects.toThrow(/scope_matches_ownership/);
  });

  it("refuses an attributed observation with no scope", async () => {
    // The other direction, and just as wrong: a claim of knowledge nobody has.
    await expect(observation({ ownershipState: "attributed" })).rejects.toThrow(/scope_matches_ownership/);
  });

  it("refuses an unattributed observation that was applied", async () => {
    // OBS-3: quarantine means it is applied to no tenant's state, and
    // `applied_at` is the record of having done so.
    await expect(observation({ appliedAt: new Date().toISOString() })).rejects.toThrow(
      /unattributed_is_never_applied/,
    );
  });

  it("refuses an error bound on a provider-asserted time", async () => {
    // OBS-16: only a fact timed in our own clock domain has a real bound. A
    // provider's asserted time has `errorBoundMs: unknown`, and r1's attempt to
    // derive one from delivery-delay spread was deleted as unsound.
    await expect(observation({ errorBoundMs: 40 })).rejects.toThrow(/error_bound_only_local/);
  });

  it("refuses a negative error bound", async () => {
    // A measured bound is a magnitude. No measurement justifies -1.
    await expect(observation({ timingQuality: "local", errorBoundMs: -1 })).rejects.toThrow(
      /error_bound_only_local/,
    );
  });

  it("allows an error bound on a locally timed fact", async () => {
    await observation({ timingQuality: "local", errorBoundMs: 5 });
    const [{ count }] = await sql<{ count: number }[]>`SELECT count(*)::int FROM observations`;
    expect(count).toBe(1);
  });

  it("refuses a half-anchored bound", async () => {
    // OBS-17: a bound requires TWO real anchors. With one, the value is
    // `unknown` — never an interval with a guessed end.
    await expect(observation({ boundEarliest: new Date().toISOString() })).rejects.toThrow(
      /bound_needs_two_anchors/,
    );
  });

  it("refuses a bound that ends before it starts", async () => {
    const now = Date.now();
    await expect(
      observation({
        boundEarliest: new Date(now).toISOString(),
        boundLatest: new Date(now - 1000).toISOString(),
      }),
    ).rejects.toThrow(/bound_needs_two_anchors/);
  });

  it("refuses `completeness: bounded` with no bound at all", async () => {
    await expect(observation({ completeness: "bounded" })).rejects.toThrow(/bounded_carries_its_bound/);
  });
});

describe("the webhook inbox (06 r2 OBS-23, OBS-24)", () => {
  async function delivery(o: { stableKey: string; token?: string; ordinal?: number; verified?: string; state?: string }) {
    return sql`INSERT INTO observation_inbox
        (adapter_connection_id, adapter_connection_generation, receive_ordinal, event_type, stable_key,
         idempotency_token, signature_verified, raw_payload_ref, state)
      VALUES ('acn_fixed_connection', 1, ${o.ordinal ?? 1}, 'call-status', ${o.stableKey},
              ${o.token ?? null}, ${o.verified ?? "yes"}, ${newId("raw")}, ${o.state ?? "pending"})`;
  }

  it("dedupes on the stable key, not on the delivery's idempotency token", async () => {
    // OBS-23/OBS-24: Twilio's token is documented as the way to DISTINGUISH
    // retries, so it changes between them. Applying an event twice because the
    // token differed is the bug; the stable key is what prevents it.
    await delivery({ stableKey: "CA123:completed:4", token: "token-a", ordinal: 1 });
    await expect(delivery({ stableKey: "CA123:completed:4", token: "token-b", ordinal: 2 })).rejects.toThrow(
      /observation_inbox_stable_key_idx/,
    );
  });

  it("refuses an unverified delivery that is not marked refused", async () => {
    // Authenticate before anything looks at the content.
    await expect(delivery({ stableKey: "CA999:completed:1", verified: "no" })).rejects.toThrow(
      /unverified_is_refused/,
    );
  });

  it("does not let an unverified delivery occupy a genuine event's dedupe slot", async () => {
    // The keys are (CallSid, CallStatus, SequenceNumber) — guessable, not
    // secret. Without a partial index, an unsigned request posted first would
    // take the slot and the real callback would be dropped as a duplicate.
    await delivery({ stableKey: "CA777:completed:1", verified: "no", state: "refused", ordinal: 1 });
    await delivery({ stableKey: "CA777:completed:1", verified: "yes", ordinal: 2 });
    const [{ count }] = await sql<{ count: number }[]>`
      SELECT count(*)::int FROM observation_inbox WHERE stable_key = 'CA777:completed:1'`;
    expect(count).toBe(2);
  });

  it("keeps receive ordinals unique within a connection generation", async () => {
    // OBS-6 calls `receiveOrdinal` the only ordering an adapter can guarantee.
    await delivery({ stableKey: "CA555:ringing:1", ordinal: 7 });
    await expect(delivery({ stableKey: "CA555:answered:2", ordinal: 7 })).rejects.toThrow(
      /observation_inbox_receive_idx/,
    );
  });
});

describe("agent sessions (06 r2 §1.1)", () => {
  it("permits only one active session per agent", async () => {
    // `agentSessionGeneration` decides which browser holds an agent's media.
    // Two active sessions is two browsers both believing they do.
    const tenantId = newId("tnt");
    const userId = newId("usr");
    await sql`INSERT INTO tenants (id, name) VALUES (${tenantId}, 'Test')`;
    await sql`INSERT INTO users (id, email, name) VALUES (${userId}, 'a@example.com', 'A')`;
    await sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation) VALUES (${newId("ses")}, ${tenantId}, ${userId}, 1)`;
    await expect(
      sql`INSERT INTO agent_sessions (id, tenant_id, user_id, generation) VALUES (${newId("ses")}, ${tenantId}, ${userId}, 2)`,
    ).rejects.toThrow(/agent_sessions_one_active_idx/);
  });
});

describe("the event log (00 §1.4)", () => {
  it("orders by an explicit commit sequence, never by id", async () => {
    // ID-9/ID-10: ids are random and carry no ordering. `logPosition` is the
    // order, and it is the column every tiebreak reads.
    const { tenantId, clientId } = await aScope();
    const decisionSeq = await aDecision();
    for (const type of ["interaction.started", "queue.entered", "offer.made"]) {
      await sql`INSERT INTO call_events (id, decision_seq, tenant_id, client_id, type, payload, leader_epoch)
                VALUES (${newId("obs")}, ${decisionSeq}, ${tenantId}, ${clientId}, ${type}, '{}'::jsonb, 1)`;
    }
    const rows = await sql<{ type: string; log_position: string }[]>`
      SELECT type, log_position FROM call_events ORDER BY log_position`;
    expect(rows.map((r) => r.type)).toEqual(["interaction.started", "queue.entered", "offer.made"]);
    expect(rows.map((r) => Number(r.log_position))).toEqual([1, 2, 3]);
  });

  it("refuses an error bound on a provider-asserted event time", async () => {
    // The same rule as the observation envelope, applied to the log: no
    // threshold in this product is ever derived from a provider's clock
    // (OBS-18).
    const { tenantId, clientId } = await aScope();
    await expect(
      sql`INSERT INTO call_events (id, tenant_id, client_id, type, payload, leader_epoch, timing_quality, error_bound_ms)
          VALUES (${newId("obs")}, ${tenantId}, ${clientId}, 'leg.answered', '{}'::jsonb, 1, 'provider-asserted', 30)`,
    ).rejects.toThrow(/call_events_error_bound_only_local/);
  });

  it("refuses an event whose client belongs to another tenant", async () => {
    const other = newId("tnt");
    const { clientId } = await aScope();
    await sql`INSERT INTO tenants (id, name) VALUES (${other}, 'Other')`;
    await expect(
      sql`INSERT INTO call_events (id, tenant_id, client_id, type, payload, leader_epoch)
          VALUES (${newId("obs")}, ${other}, ${clientId}, 'leg.answered', '{}'::jsonb, 1)`,
    ).rejects.toThrow(/call_events_client_in_tenant_fk/);
  });
});

describe("report facts (0023; plan 02 P0)", () => {
  async function aQueue(tenantId: string, clientId: string): Promise<string> {
    const id = newId("que");
    await sql`INSERT INTO queues (id, tenant_id, client_id, name) VALUES (${id}, ${tenantId}, ${clientId}, 'Q')`;
    return id;
  }
  async function aVisit(fields: { state?: string; exit?: string | null; waitMs?: number | null; completeness?: string | null; sl?: number; short?: number } = {}) {
    const { tenantId, clientId, interactionId } = await aScope();
    const queueId = await aQueue(tenantId, clientId);
    const left = (fields.state ?? "left") === "left";
    return sql`INSERT INTO queue_visits (id, tenant_id, client_id, interaction_id, entered_at, max_wait_seconds, state, exit_reason, exited_at, queue_id,
        sl_threshold_seconds, short_abandon_seconds, wait_ms, wait_completeness)
      VALUES (${newId("qvs")}, ${tenantId}, ${clientId}, ${interactionId}, now(), 120, ${fields.state ?? "left"}, ${fields.exit === undefined ? (left ? "answered" : null) : fields.exit},
        ${left ? sql`now()` : null}, ${queueId}, ${fields.sl ?? 20}, ${fields.short ?? 5},
        ${fields.waitMs === undefined ? (left ? 1000 : null) : fields.waitMs}, ${fields.completeness === undefined ? (left ? "observed" : null) : fields.completeness})`;
  }

  it("a queue's T is 5–600 s and its S 0–60 s (D5; 03 §12.1)", async () => {
    const { tenantId, clientId } = await aScope();
    const id = await aQueue(tenantId, clientId);
    await expect(sql`UPDATE queues SET sl_threshold_seconds = 4 WHERE id = ${id}`).rejects.toThrow(/queues_sl_threshold_bounds/);
    await expect(sql`UPDATE queues SET sl_threshold_seconds = 601 WHERE id = ${id}`).rejects.toThrow(/queues_sl_threshold_bounds/);
    await expect(sql`UPDATE queues SET short_abandon_seconds = -1 WHERE id = ${id}`).rejects.toThrow(/queues_short_abandon_bounds/);
    await expect(sql`UPDATE queues SET short_abandon_seconds = 61 WHERE id = ${id}`).rejects.toThrow(/queues_short_abandon_bounds/);
    await sql`UPDATE queues SET sl_threshold_seconds = 600, short_abandon_seconds = 0 WHERE id = ${id}`;
  });

  it("a visit may exit rejected-empty (MW-2), and nothing outside the M1 exit reasons", async () => {
    await aVisit({ exit: "rejected-empty", waitMs: 0 });
    await expect(aVisit({ exit: "overflowed" })).rejects.toThrow(/queue_visits_exit_reason_check/);
  });

  it("a visit that left says what its wait is worth; one still waiting says nothing yet", async () => {
    await aVisit({ state: "waiting" });
    await expect(aVisit({ completeness: null, waitMs: null })).rejects.toThrow(/queue_visits_left_has_wait/);
    await expect(aVisit({ state: "waiting", completeness: "unknown" })).rejects.toThrow(/queue_visits_left_has_wait/);
    await expect(aVisit({ completeness: "guessed" })).rejects.toThrow(/queue_visits_wait_completeness_check/);
  });

  it("an unknown wait is no number, and a known one is a non-negative number", async () => {
    await aVisit({ exit: "unknown", completeness: "unknown", waitMs: null });
    await expect(aVisit({ exit: "unknown", completeness: "unknown", waitMs: 0 })).rejects.toThrow(/queue_visits_unknown_has_no_wait/);
    await expect(aVisit({ completeness: "bounded", waitMs: null })).rejects.toThrow(/queue_visits_unknown_has_no_wait/);
    await expect(aVisit({ waitMs: -1 })).rejects.toThrow(/queue_visits_wait_nonnegative/);
  });

  it("a visit's stamped thresholds obey the queue's bounds", async () => {
    await expect(aVisit({ sl: 0 })).rejects.toThrow(/queue_visits_thresholds_bounds/);
    await expect(aVisit({ short: 61 })).rejects.toThrow(/queue_visits_thresholds_bounds/);
  });

  it("an interaction's line is a number of its own client (§0.5)", async () => {
    const { tenantId, interactionId } = await aScope();
    const other = newId("cli");
    await sql`INSERT INTO clients (id, tenant_id, name) VALUES (${other}, ${tenantId}, 'Other')`;
    await sql`INSERT INTO numbers (id, e164, tenant_id, client_id, label) VALUES ('num_otherxxxxxxxxxxx', '+27215550199', ${tenantId}, ${other}, 'Other')`;
    await expect(sql`UPDATE interactions SET number_id = 'num_otherxxxxxxxxxxx' WHERE id = ${interactionId}`).rejects.toThrow(/interactions_number_in_scope_fk/);
  });

  it("a caller number is scoped to its interaction's client; only a presented one has a key, of 32 bytes", async () => {
    const { tenantId, clientId, interactionId } = await aScope();
    const key = Buffer.alloc(32, 7);
    const row = (cls: string, e164: string | null, k: Buffer | null, client = clientId) => sql`INSERT INTO caller_numbers
      (interaction_id, tenant_id, client_id, started_at, number_class, e164, number_key) VALUES (${interactionId}, ${tenantId}, ${client}, now(), ${cls}, ${e164}, ${k})`;
    const other = newId("cli");
    await sql`INSERT INTO clients (id, tenant_id, name) VALUES (${other}, ${tenantId}, 'Other')`;
    await expect(row("presented", "+27825550123", key, other)).rejects.toThrow(/caller_numbers_interaction_in_scope_fk/);
    await expect(row("withheld", null, key)).rejects.toThrow(/caller_numbers_key_only_presented/);
    await expect(row("presented", "+27825550123", Buffer.alloc(16))).rejects.toThrow(/caller_numbers_key_length/);
    await expect(row("unrecognised", "+27825550123", null)).rejects.toThrow(/caller_numbers_presented_has_number/);
    await row("unrecognised", null, null);
  });
});
