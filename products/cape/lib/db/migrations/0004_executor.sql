-- A command's conflict set, as a predicate SQL can actually evaluate.
--
-- Three things defeat the obvious CHECKs, and all three pass silently:
--   * `ARRAY[NULL]` makes `resource_id = ANY(...)` evaluate to NULL, and a
--     CHECK accepts NULL — so a command can name a conflict set of nothing;
--   * `array_length(x, 1)` counts the FIRST DIMENSION, so `ARRAY[['a','b']]`
--     has length 1 and satisfies a one-expectation-per-resource count with two
--     resources in it;
--   * duplicate members make the count agree while the mapping does not.
--
-- `cardinality` counts elements rather than dimensions. REV-1 wants one
-- expectation PER affected resource, which means the two sets must be equal —
-- expressible here, in an IMMUTABLE function, even though a CHECK may not
-- contain a subquery.
--
-- It returns false or RAISES; SQL's `AND` is not a short-circuit contract, so a
-- sufficiently malformed value may error rather than return false. Both are
-- refusals, which is the point, and the CHECK below demands an explicit `IS
-- TRUE` so a NULL is never mistaken for consent.
CREATE FUNCTION command_conflict_set_is_valid(affected text[], expectations jsonb)
RETURNS boolean AS $$
  SELECT affected IS NOT NULL
     AND array_ndims(affected) = 1
     AND cardinality(affected) >= 1
     AND array_position(affected, NULL) IS NULL
     AND cardinality(affected) = (SELECT count(DISTINCT a) FROM unnest(affected) AS a)
     AND jsonb_typeof(expectations) = 'array'
     AND jsonb_array_length(expectations) = cardinality(affected)
     -- Presence is not type. `->> 'x' IS NOT NULL` is satisfied by
     -- `"kind": "banana"`, `"revisionAtCommit": -1` and
     -- `"barrierSeq": "oops"` alike, and malformed fence data then reaches the
     -- executor this check exists to protect.
     AND NOT EXISTS (
           SELECT 1 FROM jsonb_array_elements(expectations) AS e
           WHERE jsonb_typeof(e.value) <> 'object'
              -- `COALESCE(..., 'missing')` because an ABSENT key makes
              -- `jsonb_typeof` return NULL, `NULL <> 'string'` is NULL, and the
              -- row is then not selected at all — so the omission passes the
              -- very check written to catch it. The same three-valued trap as
              -- everywhere else in this file.
              OR COALESCE(jsonb_typeof(e.value -> 'resourceId'), 'missing') <> 'string'
              OR COALESCE(jsonb_typeof(e.value -> 'kind'), 'missing') <> 'string'
              OR (e.value ->> 'kind') NOT IN ('interaction', 'media_session', 'leg', 'recording', 'fork')
              OR COALESCE(jsonb_typeof(e.value -> 'revisionAtCommit'), 'missing') <> 'number'
              OR COALESCE(jsonb_typeof(e.value -> 'barrierSeq'), 'missing') <> 'number'
              -- Integral and non-negative: REV-1's counters are commit counts,
              -- and 1.5 or -1 is a malformed intent rather than a small one.
              OR (e.value ->> 'revisionAtCommit')::numeric < 0
              OR (e.value ->> 'barrierSeq')::numeric < 0
              OR (e.value ->> 'revisionAtCommit')::numeric
                 <> trunc((e.value ->> 'revisionAtCommit')::numeric)
              OR (e.value ->> 'barrierSeq')::numeric <> trunc((e.value ->> 'barrierSeq')::numeric)
         )
     AND (SELECT array_agg(DISTINCT e.value ->> 'resourceId')
            FROM jsonb_array_elements(expectations) AS e)
         @> affected
     AND (SELECT count(DISTINCT e.value ->> 'resourceId') FROM jsonb_array_elements(expectations) AS e)
         = cardinality(affected);
$$ LANGUAGE sql IMMUTABLE;

-- Cape Calls — 0004: operations, commands, submissions and the two leases.
-- `06` r2 §3–§5. The shape to hold on to: an operation is `effected` when its
-- declared effect observation arrives, a command is `accepted` when the provider
-- took the request, and a SUBMISSION is what a knowledge state attaches to. A
-- command inherits the worst knowledge state over its submissions (ES-3).

CREATE TABLE operations (
  id text PRIMARY KEY,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text REFERENCES clients(id) ON DELETE RESTRICT,
  interaction_id text,
  kind text NOT NULL,
  effect_observation text NOT NULL,
  state text NOT NULL DEFAULT 'planned',
  effect_deadline timestamptz NOT NULL,
  failure_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CONSTRAINT operations_state_check CHECK (
    state IN ('planned', 'in_flight', 'effected', 'failed', 'cancelled', 'unresolved')
  ),
  CONSTRAINT operations_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
    REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  -- The whole triple. A two-column pair still accepts an interaction owned by a
  -- DIFFERENT client of the same tenant, which is the cross-client leak the
  -- boundary exists to stop.
  CONSTRAINT operations_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  -- A composite FK is skipped entirely when a column is NULL (MATCH SIMPLE), so
  -- without this an interaction-scoped operation could simply omit the client
  -- and escape the check. Agent- and tenant-scoped operations have no
  -- interaction and are unaffected.
  CONSTRAINT operations_interaction_implies_client CHECK (
    interaction_id IS NULL OR client_id IS NOT NULL
  ),
  -- What a command references, so it cannot adopt an operation from elsewhere.
  CONSTRAINT operations_id_scope_key UNIQUE (id, tenant_id, client_id),
  CONSTRAINT operations_id_tenant_key UNIQUE (id, tenant_id),
  -- What an admission row references: the operation that asked for the member,
  -- pinned to the interaction the member is joining.
  CONSTRAINT operations_id_interaction_key UNIQUE (id, interaction_id)
);
CREATE INDEX operations_state_idx ON operations (state, effect_deadline);

CREATE TABLE commands (
  id text PRIMARY KEY,
  operation_id text NOT NULL,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text,
  -- Composite, not two independent keys: an intent may not name an interaction
  -- belonging to another tenant, and `06` FX-18 makes that a dispatch-time
  -- refusal (`scope_violation`). This is the same rule one layer down, where it
  -- cannot be forgotten.
  interaction_id text,
  resource_id text NOT NULL,
  -- No DEFAULT on either: an empty conflict set is not a command with nothing
  -- to lock, it is a command nobody classified, and a default would make the
  -- unclassified form the easy one to write (CMD-1, REV-1).
  affected_resources text[] NOT NULL,
  resource_expectations jsonb NOT NULL,
  fence_class text NOT NULL,
  leader_epoch integer NOT NULL,
  -- A5: which decision transaction committed this command, and where it sat
  -- inside it. `06` ID-9 forbids ordering by id and CMD-2 commits intents with
  -- their decision, so the dispatch order is (decision, ordinal) — not
  -- `created_at`, which several commands of one transaction share to the
  -- microsecond, and not the id, which is random by design.
  decision_seq bigint NOT NULL REFERENCES decisions(seq) ON DELETE RESTRICT,
  decision_ordinal integer NOT NULL,
  routing_generation integer,
  agent_session_generation integer,
  campaign_epoch integer,
  claim_id text,
  reservation_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  attempt_id text,
  deadline_token_id text,
  policy_ref text,
  depends_on jsonb NOT NULL DEFAULT '[]'::jsonb,
  deadline timestamptz NOT NULL,
  desired_effect jsonb NOT NULL,
  effect_class text NOT NULL,
  -- No DEFAULT: RT-5 derives this from the ADAPTER'S MECHANISM, not from the
  -- seam verb, and the mechanisms that need `last-writer-unsafe` — recording
  -- capture state, a Twilio redirect holding a leg in a session — are exactly
  -- the ones where defaulting to `ordinary` silently selects the weaker
  -- semantics and lets a late provider write revert a refusal (FX-13).
  conflict_class text NOT NULL,
  priority text NOT NULL DEFAULT 'normal',
  capability_refs text[] NOT NULL DEFAULT '{}',
  state text NOT NULL DEFAULT 'pending',
  failure_reason text,
  executor_epoch integer,
  quarantined_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  settled_at timestamptz,
  CONSTRAINT commands_fence_class_check CHECK (fence_class IN ('strict-revision', 'epoch-only')),
  CONSTRAINT commands_effect_class_check CHECK (
    effect_class IN ('convergent', 'generative-guarded', 'generative-chargeable', 'irreversible-external')
  ),
  CONSTRAINT commands_conflict_class_check CHECK (conflict_class IN ('ordinary', 'last-writer-unsafe')),
  CONSTRAINT commands_priority_check CHECK (priority IN ('normal', 'preemptive')),
  CONSTRAINT commands_state_check CHECK (
    state IN ('pending', 'submitted', 'accepted', 'failed', 'uncertain', 'cancelled', 'unresolved')
  ),
  -- CMD-1: the primary resource is the serialisation key and MUST also be a
  -- member of the conflict set. A command locking a set that excludes the thing
  -- it mutates is a command the fence cannot protect. Wrapped in `IS TRUE`
  -- because `= ANY` over an array containing NULL is NULL, and a CHECK accepts
  -- NULL — the difference between "no" and "we could not tell".
  CONSTRAINT commands_primary_is_affected CHECK ((resource_id = ANY (affected_resources)) IS TRUE),
  -- REV-1: one expectation per affected resource, as a set equality rather than
  -- a count. The executor still revalidates every entry's counters against live
  -- state before dispatch (FX-18); this is the shape check that stops a
  -- malformed intent being committed in the first place.
  CONSTRAINT commands_conflict_set_valid CHECK (
    command_conflict_set_is_valid(affected_resources, resource_expectations) IS TRUE
  ),
  CONSTRAINT commands_decision_ordinal_positive CHECK (decision_ordinal >= 0),
  CONSTRAINT commands_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
    REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT commands_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT commands_interaction_implies_client CHECK (
    interaction_id IS NULL OR client_id IS NOT NULL
  ),
  -- The command's own scope must be its operation's scope. An `operation_id`
  -- that only has to EXIST lets a command in tenant B carry out an operation
  -- belonging to tenant A.
  CONSTRAINT commands_operation_in_scope_fk FOREIGN KEY (operation_id, tenant_id, client_id)
    REFERENCES operations (id, tenant_id, client_id) ON DELETE RESTRICT,
  -- Same MATCH SIMPLE trap: a command with no client would skip the key above.
  -- Every command has an operation, so the pair is always checkable.
  CONSTRAINT commands_operation_in_tenant_fk FOREIGN KEY (operation_id, tenant_id)
    REFERENCES operations (id, tenant_id) ON DELETE RESTRICT,
  -- What the unresolved-execution record references.
  CONSTRAINT commands_id_operation_key UNIQUE (id, operation_id)
);
-- Dispatch order is the decision's commit order, then position within it
-- (EX-7: commands for one resource execute in commit order, one at a time).
CREATE INDEX commands_dispatch_idx ON commands (state, decision_seq, decision_ordinal);
CREATE INDEX commands_resource_idx ON commands (resource_id, state);
CREATE INDEX commands_operation_idx ON commands (operation_id);
-- One command may not occupy two places in one decision.
CREATE UNIQUE INDEX commands_decision_order_idx ON commands (decision_seq, decision_ordinal);

-- CMD-5: written BEFORE the request leaves the process. The pre-send record is
-- NECESSARY for ES-4(1) 'never-executed' and not sufficient on its own — it has
-- to be paired with positive evidence that nothing was sent (the fence, the
-- capability check, the reservation check or the egress gate refusing). The
-- record alone cannot distinguish "refused before sending" from "crashed after
-- sending", which is why ES-5 refuses to read absence as proof.
CREATE TABLE command_submissions (
  id text PRIMARY KEY,
  command_id text NOT NULL REFERENCES commands(id) ON DELETE RESTRICT,
  executor_epoch integer NOT NULL,
  request_fingerprint text NOT NULL,
  knowledge_state text NOT NULL DEFAULT 'execution-unknown',
  proof_source text,
  -- Two timestamps, because CMD-5's pre-send record is written BEFORE the
  -- request leaves and a single column cannot mean both.
  --
  -- `pre_send_at` is when we durably recorded the intention. `dispatched_at` is
  -- when bytes actually went, and stays NULL if the egress gate, the fence or
  -- the reservation check refused afterwards — which is precisely ES-4 source
  -- 1, the only local proof we can ever hold. Collapsing them would make a
  -- legitimate late refusal unrepresentable, and would tempt a reader into the
  -- opposite error: inferring non-dispatch from a NULL, which proves nothing
  -- either (a crash between send and write looks identical).
  pre_send_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  responded_at timestamptz,
  response_class text,
  raw_response_ref text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT command_submissions_knowledge_check CHECK (
    knowledge_state IN ('absent-now', 'never-executed', 'execution-unknown')
  ),
  CONSTRAINT command_submissions_proof_check CHECK (
    proof_source IS NULL
    OR proof_source IN ('pre-dispatch-local', 'provider-rejection', 'duplicate-refusal')
  ),
  -- ES-4: those three sources are the ONLY things that produce a
  -- 'never-executed'. A row claiming it without naming one is a defect, and
  -- this is the cheapest place to catch it.
  CONSTRAINT command_submissions_never_executed_needs_proof CHECK (
    knowledge_state <> 'never-executed' OR proof_source IS NOT NULL
  ),
  CONSTRAINT command_submissions_response_class_check CHECK (
    response_class IS NULL OR response_class IN ('accepted', 'rejected', 'timeout', 'error')
  ),
  -- A submission the provider ACCEPTED cannot also be one that created nothing.
  -- The two halves contradict, and the contradiction is the shape a bug takes
  -- when a response handler writes an outcome and a reconciler writes a
  -- knowledge state without reading each other (ES-2, ES-4).
  CONSTRAINT command_submissions_accepted_is_not_never_executed CHECK (
    response_class IS DISTINCT FROM 'accepted' OR knowledge_state <> 'never-executed'
  ),
  -- ES-4 source 1 is the PRE-DISPATCH local proof: the record exists and
  -- nothing left the process. `dispatched_at` now means exactly "bytes went",
  -- so this stays a real contradiction — while a pre-send record followed by an
  -- egress refusal, which has `pre_send_at` and no `dispatched_at`, remains
  -- representable.
  CONSTRAINT command_submissions_pre_dispatch_proof_never_dispatched CHECK (
    proof_source IS DISTINCT FROM 'pre-dispatch-local' OR dispatched_at IS NULL
  ),
  -- NOT "every response implies a dispatch time". A TLS or connection failure
  -- before any request byte leaves is `response_class: 'error'` with no
  -- dispatch time, and its knowledge state stays `execution-unknown` — exactly
  -- the honest case ES-2 is about. Only a PROVIDER response implies that
  -- something reached the provider.
  CONSTRAINT command_submissions_provider_response_implies_dispatch CHECK (
    response_class IS NULL
    OR response_class IN ('error', 'timeout')
    OR dispatched_at IS NOT NULL
  )
);
CREATE INDEX command_submissions_command_idx ON command_submissions (command_id);

CREATE TABLE executor_leases (
  epoch integer PRIMARY KEY,
  instance_identity text NOT NULL,
  state text NOT NULL DEFAULT 'active',
  stop_proof text,
  in_flight_at_proof integer,
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  CONSTRAINT executor_leases_state_check CHECK (state IN ('active', 'stopping', 'stopped')),
  CONSTRAINT executor_leases_stop_proof_check CHECK (
    stop_proof IS NULL
    OR stop_proof IN ('self-fenced', 'process-instance-terminated', 'egress-fenced', 'credential-rotated')
  ),
  -- FX-3: a lease reaching 'stopped' without a proof is exactly the state a
  -- standby must never take over from.
  CONSTRAINT executor_leases_stopped_needs_proof CHECK (state <> 'stopped' OR stop_proof IS NOT NULL),
  -- FX-3 proof 1: `self-fenced` MEANS the outgoing executor closed its egress
  -- gate and drained — "zero by construction". A self-fenced claim with
  -- requests still in flight is not a weaker proof, it is an incoherent one,
  -- and the nonzero case belongs to proof 2 (verified process-instance
  -- termination), which FX-4 explicitly allows to be nonzero.
  --
  -- `IS NOT DISTINCT FROM`, not `=`: a NULL in-flight count makes `= 0`
  -- evaluate to NULL, and a CHECK accepts NULL. "We did not record how many
  -- were in flight" would then satisfy a proof whose entire content is that
  -- the number was zero.
  CONSTRAINT executor_leases_self_fenced_is_drained CHECK (
    stop_proof IS DISTINCT FROM 'self-fenced' OR in_flight_at_proof IS NOT DISTINCT FROM 0
  ),
  CONSTRAINT executor_leases_in_flight_nonnegative CHECK (
    in_flight_at_proof IS NULL OR in_flight_at_proof >= 0
  ),
  CONSTRAINT executor_leases_epoch_positive CHECK (epoch > 0)
);
-- At most one executor that has NOT yet proven it stopped.
--
-- The obvious index — unique on `state` where state = 'active' — is not enough,
-- and the hole is worth naming because it is the exact handover FX-3 forbids:
-- take epoch 1 active, move it to `stopping` with no proof, insert epoch 2
-- active. Two rows, neither `active` twice, and a second sender is live while
-- the first has proven nothing. `stopping` is a lease that may still be
-- sending (FX-1: a database lease is coordination, not authorisation), so it
-- occupies this slot exactly as `active` does. A constant key is what makes it
-- one slot rather than one per state value.
CREATE UNIQUE INDEX executor_leases_one_live_idx ON executor_leases ((true)) WHERE state IN ('active', 'stopping');

-- The slot above says "one live lease at a time". It does not say the history
-- is honest, and four sequences get round it while never breaking it:
--
--   1. delete the live lease, then insert a new active one;
--   2. update a `stopped` lease back to `active`, clearing its proof;
--   3. rewrite an active row's `epoch` or `instance_identity` in place, so the
--      slot's owner changes without anything stopping;
--   4. grant a LOWER epoch once the slot is free, and replay an old authority.
--
-- Each ends with a second sender and a lease table that looks correct. FX-3
-- describes a lifecycle, not a snapshot, so the lifecycle is what has to be
-- enforced: identity is immutable, `stopped` is terminal, nothing that was ever
-- live may be deleted, and epochs only go up (GEN-1 — an epoch that can be
-- reused is not a fence).
CREATE FUNCTION lease_lifecycle() RETURNS trigger AS $$
DECLARE
  highest integer;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'lease_lifecycle: a lease is history, not scratch space (epoch %)', OLD.epoch
      USING ERRCODE = 'check_violation';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Two things this line has to get right, and the obvious version gets
    -- neither. UNQUALIFIED, `executor_leases` resolves through `search_path`,
    -- which puts the session's temporary schema FIRST — so anyone able to
    -- create a temp table of that name makes this read NULL and any epoch
    -- look fresh. And an UNSERIALISED read races: two grants can both see
    -- max 5, one takes 7 and stops it, the other then takes 6 into a slot that
    -- is now free. The advisory lock is held to COMMIT, so grants queue.
    -- The lock serialises grants; it does NOT refresh a snapshot. Under
    -- REPEATABLE READ or SERIALIZABLE the max query below still reads the
    -- snapshot this transaction took before waiting, so a grant that committed
    -- and stopped in the meantime is invisible and a LOWER epoch looks free.
    -- This primitive is Read-Committed-only, and says so rather than depending
    -- on the server default staying what it is today.
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'lease_lifecycle: an epoch may only be granted at READ COMMITTED (this transaction is %)',
        current_setting('transaction_isolation')
        USING ERRCODE = 'invalid_transaction_state';
    END IF;
    PERFORM pg_advisory_xact_lock(TG_RELID::bigint);
    EXECUTE format('SELECT max(epoch) FROM %I.%I', TG_TABLE_SCHEMA, TG_TABLE_NAME) INTO highest;
    IF highest IS NOT NULL AND NEW.epoch <= highest THEN
      RAISE EXCEPTION 'lease_lifecycle: epoch % is not above the highest granted (%)', NEW.epoch, highest
        USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;

  IF NEW.epoch <> OLD.epoch OR NEW.instance_identity <> OLD.instance_identity THEN
    RAISE EXCEPTION 'lease_lifecycle: epoch and instance identity are immutable (epoch %)', OLD.epoch
      USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.state = 'stopped' AND NEW.state <> 'stopped' THEN
    RAISE EXCEPTION 'lease_lifecycle: epoch % has stopped; it cannot be resurrected', OLD.epoch
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER executor_leases_lifecycle_trg
  BEFORE INSERT OR UPDATE OR DELETE ON executor_leases
  FOR EACH ROW EXECUTE FUNCTION lease_lifecycle();

CREATE TABLE engine_leases (
  epoch integer PRIMARY KEY,
  instance_identity text NOT NULL,
  state text NOT NULL DEFAULT 'active',
  heartbeat_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz NOT NULL DEFAULT now(),
  stopped_at timestamptz,
  CONSTRAINT engine_leases_state_check CHECK (state IN ('active', 'stopped'))
);
-- The single writer (`00` §1.3), as an index rather than a convention — and the
-- same lifecycle as the executor's, for the same reason: `leaderEpoch` is a
-- fence, and a fence whose epoch can be deleted, rewritten or reused is not
-- one (GEN-1).
CREATE UNIQUE INDEX engine_leases_one_active_idx ON engine_leases ((true)) WHERE state = 'active';
CREATE TRIGGER engine_leases_lifecycle_trg
  BEFORE INSERT OR UPDATE OR DELETE ON engine_leases
  FOR EACH ROW EXECUTE FUNCTION lease_lifecycle();

-- ES-15. Never auto-closed by the passage of time (ES-16).
CREATE TABLE unresolved_executions (
  id text PRIMARY KEY,
  command_id text NOT NULL,
  operation_id text NOT NULL,
  attempt_id text,
  interaction_id text,
  resource_id text NOT NULL,
  effect_class text NOT NULL,
  chargeable text NOT NULL,
  submissions jsonb NOT NULL DEFAULT '[]'::jsonb,
  reservation_refs jsonb NOT NULL DEFAULT '[]'::jsonb,
  evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  knowledge_state text NOT NULL,
  subject_ref text,
  disposition text NOT NULL DEFAULT 'open',
  acknowledged_by text,
  acknowledged_at timestamptz,
  submitted_at timestamptz NOT NULL,
  last_evidence_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT unresolved_executions_chargeable_check CHECK (chargeable IN ('yes', 'no')),
  CONSTRAINT unresolved_executions_disposition_check CHECK (
    disposition IN ('open', 'closed-by-evidence', 'closed-by-operator', 'closed-by-policy')
  ),
  -- The record is about ONE command of ONE operation. Two independent keys let
  -- it name a command and an unrelated operation, which is a worklist item
  -- nobody can act on.
  CONSTRAINT unresolved_executions_command_of_operation_fk FOREIGN KEY (command_id, operation_id)
    REFERENCES commands (id, operation_id) ON DELETE RESTRICT
);
CREATE INDEX unresolved_executions_open_idx ON unresolved_executions (disposition, submitted_at);

-- ADM-1's rows name the operation that asked for the member. The reference is
-- added here rather than in 0003 because `operations` is created above.
ALTER TABLE admissions
  ADD CONSTRAINT admissions_operation_in_interaction_fk FOREIGN KEY (operation_id, interaction_id)
  REFERENCES operations (id, interaction_id) ON DELETE RESTRICT;

-- A command's scope must be its operation's scope — all three parts, nulls
-- included.
--
-- A composite foreign key cannot say this. `MATCH SIMPLE` skips the whole check
-- the moment one column is NULL, so a command with `client_id` and
-- `interaction_id` NULL slips past a triple that was meant to pin it, and
-- `MATCH FULL` is no use either: it would force every command to carry an
-- interaction, when the contract explicitly allows agent- and tenant-scoped
-- ones (CMD-1). The same asymmetry lets a command name interaction I2 while its
-- operation is about I1 — both pairs valid, the pair of them wrong.
--
-- `IS DISTINCT FROM` is the null-aware equality this needs, and a trigger is
-- where it can be written.
CREATE FUNCTION command_scope_matches_operation() RETURNS trigger AS $$
DECLARE
  op record;
  found_rows integer;
BEGIN
  -- Schema-qualified through the triggering table's own schema, for the reason
  -- the lease trigger is: an unqualified `operations` resolves through
  -- `search_path`, and a temporary table of that name would let a caller supply
  -- a fake parent whose scope agrees with the row being written.
  EXECUTE format(
    'SELECT tenant_id, client_id, interaction_id FROM %I.operations WHERE id = $1', TG_TABLE_SCHEMA
  ) INTO op USING NEW.operation_id;
  -- `GET DIAGNOSTICS`, not `FOUND`: plpgsql's FOUND is set by SELECT INTO and
  -- the DML statements, and EXECUTE leaves it alone — so `IF NOT FOUND` after
  -- dynamic SQL reads whatever the last other statement left behind.
  GET DIAGNOSTICS found_rows = ROW_COUNT;
  IF found_rows = 0 THEN
    RAISE EXCEPTION 'command_scope_matches_operation: operation % does not exist', NEW.operation_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM op.tenant_id
     OR NEW.client_id IS DISTINCT FROM op.client_id
     OR NEW.interaction_id IS DISTINCT FROM op.interaction_id THEN
    RAISE EXCEPTION
      'command_scope_matches_operation: command scope (%, %, %) is not operation %''s (%, %, %)',
      NEW.tenant_id, NEW.client_id, NEW.interaction_id,
      NEW.operation_id, op.tenant_id, op.client_id, op.interaction_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER commands_scope_matches_operation_trg
  BEFORE INSERT OR UPDATE ON commands
  FOR EACH ROW EXECUTE FUNCTION command_scope_matches_operation();

-- The same rule for the unresolved record, whose interaction must be the one
-- its command is about rather than a third value nobody can act on (ES-15).
CREATE FUNCTION unresolved_matches_command() RETURNS trigger AS $$
DECLARE
  cmd record;
  found_rows integer;
BEGIN
  -- Same qualification, and only the column this trigger actually compares:
  -- selecting `resource_id` and `effect_class` here without comparing them
  -- reads as validation that is not happening. The B-side writer derives those
  -- from the command (ES-15).
  EXECUTE format('SELECT interaction_id FROM %I.commands WHERE id = $1', TG_TABLE_SCHEMA)
    INTO cmd USING NEW.command_id;
  GET DIAGNOSTICS found_rows = ROW_COUNT;
  IF found_rows = 0 THEN
    RAISE EXCEPTION 'unresolved_matches_command: command % does not exist', NEW.command_id
      USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NEW.interaction_id IS DISTINCT FROM cmd.interaction_id THEN
    RAISE EXCEPTION 'unresolved_matches_command: interaction % is not command %''s (%)',
      NEW.interaction_id, NEW.command_id, cmd.interaction_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER unresolved_executions_match_command_trg
  BEFORE INSERT OR UPDATE ON unresolved_executions
  FOR EACH ROW EXECUTE FUNCTION unresolved_matches_command();

-- Committed intent identity and scope are immutable.
--
-- The scope triggers above validate a CHILD write. They cannot see a PARENT
-- moving underneath: update an operation from interaction I1 to I2 and its
-- commands silently disagree with it, with nothing running until somebody
-- touches a command for an unrelated reason — at which point a routine state
-- update fails for a change it did not make. Narrowing those triggers to
-- specific columns would hide the drift rather than fix it.
--
-- So the drift is made impossible instead. An intent is a record of a decision
-- that was taken (CMD-2); its identity and scope are facts about that moment,
-- and a later decision is a new intent rather than an edit of the old one.
-- Lifecycle columns — state, failure reason, epochs, settlement, quarantine —
-- stay mutable, which is the only thing anything legitimately updates.
CREATE FUNCTION intent_scope_is_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'intent_scope_is_immutable: %.% cannot become a different row', TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.tenant_id IS DISTINCT FROM OLD.tenant_id
     OR NEW.client_id IS DISTINCT FROM OLD.client_id
     OR NEW.interaction_id IS DISTINCT FROM OLD.interaction_id THEN
    RAISE EXCEPTION
      'intent_scope_is_immutable: %.% carries the scope its decision was taken in; a new scope is a new intent',
      TG_TABLE_NAME, OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER operations_scope_immutable_trg
  BEFORE UPDATE ON operations
  FOR EACH ROW EXECUTE FUNCTION intent_scope_is_immutable();

CREATE TRIGGER commands_scope_immutable_trg
  BEFORE UPDATE ON commands
  FOR EACH ROW EXECUTE FUNCTION intent_scope_is_immutable();

-- A command belongs to the operation it was committed under, permanently.
--
-- Freezing the scope was not enough: two operations can share a tenant, client
-- and interaction, so re-parenting a command between them passes every scope
-- check while moving its submissions' execution history to an operation they
-- were never dispatched for. `06` ID-7/8 is explicit that a re-issue mints new
-- ids rather than rewriting an existing row — one unknown submission poisons
-- its whole operation, and that only means anything while "its operation" is a
-- fixed fact.
CREATE FUNCTION command_operation_is_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.operation_id IS DISTINCT FROM OLD.operation_id THEN
    RAISE EXCEPTION
      'command_operation_is_immutable: command % was committed under operation %; a re-issue is a new command',
      OLD.id, OLD.operation_id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER commands_operation_immutable_trg
  BEFORE UPDATE ON commands
  FOR EACH ROW EXECUTE FUNCTION command_operation_is_immutable();

-- The unresolved record points at one command; if the command's identity cannot
-- move, neither can the record's meaning.
CREATE FUNCTION unresolved_identity_is_immutable() RETURNS trigger AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'unresolved_identity_is_immutable: record % cannot become a different row', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.command_id IS DISTINCT FROM OLD.command_id
     OR NEW.operation_id IS DISTINCT FROM OLD.operation_id
     OR NEW.interaction_id IS DISTINCT FROM OLD.interaction_id THEN
    RAISE EXCEPTION 'unresolved_identity_is_immutable: record % is about one command, permanently', OLD.id
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER unresolved_executions_identity_immutable_trg
  BEFORE UPDATE ON unresolved_executions
  FOR EACH ROW EXECUTE FUNCTION unresolved_identity_is_immutable();
