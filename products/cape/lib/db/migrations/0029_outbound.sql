-- Cape Calls — 0029: outbound calling, the walking skeleton (plan 03 P1).
--
-- One outbound call is built from today's parts: the agent joins a room of her
-- own first (`media_sessions.kind = 'outbound-prejoin'`, already allowed by
-- 0003), and only once her join is confirmed is the customer dialled into it
-- by one `participant.originate` (generative-chargeable, sent once) — the
-- external transfer's origination, with an attempt and an admission.
--
--  1. `call_admissions`: every evaluation of the lawful-call admission
--     (`lib/outbound/admission.ts`), one append-only row each — at the dial
--     decision, again when the agent's join is confirmed, and at the executor's
--     fence just before sending. The originate command's `policy_ref` names the
--     decision row it was committed under.
--  2. `outbound_attempts` (`att_`): one customer-directed origination — who
--     dialled, what, from which line, why, and what became of it. `placement`
--     is what we know about the request (`06` ES-25: `placed` and `unknown`
--     count as attempts, `never-executed` does not); `result` is the call's
--     system outcome (`lib/outbound/status.ts`), never an agent's choice.
--  3. `suppression_entries`: the do-not-call list admission rule 5 reads, with
--     plan 03 P2's columns so P2 adds its screens and API on this table rather
--     than a second one. P1 has no screen for it: an entry is added by SQL (the
--     integration tests, and the harness's refusal case later). Entries are
--     never deleted; removal is a column.
--
-- The other party's number is `caller_numbers`' (stage 2a's normaliser, client
-- and keyed lookup — roadmap ruling 3), written for an outbound interaction as
-- for an inbound one. `interactions.number_id` is the line dialled from.

CREATE TABLE call_admissions (
  id text PRIMARY KEY, -- pol_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text NOT NULL,
  -- Null at a dial decision that was refused (no interaction was made), and on
  -- the decision row of an admitted dial, written before its interaction.
  interaction_id text,
  attempt_id text,
  phase text NOT NULL,
  purpose text NOT NULL,
  -- What was asked, normalised; null when it was not a number at all.
  to_e164 text,
  from_number_id text,
  verdict text NOT NULL,
  -- Every rule that refused, in rule order; the first is the reason given.
  reasons jsonb NOT NULL DEFAULT '[]'::jsonb,
  profile_version text NOT NULL,
  suppression_version bigint NOT NULL DEFAULT 0,
  window_verdict jsonb,
  -- Test-only exemptions and the like, named; never silent.
  evidence jsonb NOT NULL DEFAULT '{}'::jsonb,
  evaluated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT call_admissions_phase_check CHECK (phase IN ('decision', 'fence')),
  CONSTRAINT call_admissions_purpose_check CHECK (purpose IN ('reply', 'service', 'sales', 'consent-request')),
  CONSTRAINT call_admissions_verdict_check CHECK (verdict IN ('admitted', 'refused')),
  CONSTRAINT call_admissions_reasons_array CHECK (jsonb_typeof(reasons) = 'array'),
  CONSTRAINT call_admissions_refused_has_reason CHECK ((verdict = 'refused') = (jsonb_array_length(reasons) > 0)),
  CONSTRAINT call_admissions_evidence_object CHECK (jsonb_typeof(evidence) = 'object'),
  CONSTRAINT call_admissions_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id) REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT call_admissions_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT
);
CREATE INDEX call_admissions_interaction_idx ON call_admissions (interaction_id, evaluated_at);

-- Append-only, as a database fact: an evaluation is evidence, and evidence is never rewritten.
CREATE FUNCTION call_admissions_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'call_admissions is append-only (% refused)', TG_OP;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER call_admissions_append_only_trg
  BEFORE UPDATE OR DELETE ON call_admissions
  FOR EACH ROW EXECUTE FUNCTION call_admissions_append_only();

CREATE TABLE outbound_attempts (
  id text PRIMARY KEY, -- att_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL,
  -- The console session that dialled: the join it is waiting for is this session's.
  agent_session_id text NOT NULL,
  to_e164 text NOT NULL,
  from_number_id text NOT NULL,
  purpose text NOT NULL,
  source text NOT NULL,
  source_ref text,
  -- The decision-phase admission the call was committed under (the command's `policy_ref`).
  admission_id text NOT NULL REFERENCES call_admissions(id) ON DELETE RESTRICT,
  -- The customer leg, once the agent's join is confirmed and the origination committed.
  leg_id text,
  placement text NOT NULL DEFAULT 'pending',
  result text,
  result_detail text,
  provider_status text,
  sip_cause text,
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  dial_committed_at timestamptz,
  dispatched_at timestamptz,
  ring_started_at timestamptz,
  answered_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT outbound_attempts_e164_check CHECK (to_e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT outbound_attempts_purpose_check CHECK (purpose IN ('reply', 'service', 'sales', 'consent-request')),
  CONSTRAINT outbound_attempts_source_check CHECK (source IN ('dialpad', 'worklist', 'callback', 'list')),
  CONSTRAINT outbound_attempts_placement_check CHECK (placement IN ('pending', 'placed', 'unknown', 'never-executed')),
  CONSTRAINT outbound_attempts_result_check CHECK (result IS NULL OR result IN
    ('answered', 'busy', 'no-answer', 'invalid-number', 'network-failure', 'failed', 'cancelled-by-us', 'not-placed')),
  -- A request that provably never executed placed no call: its only result is "not placed".
  CONSTRAINT outbound_attempts_never_executed_not_placed CHECK (placement <> 'never-executed' OR result IS NULL OR result = 'not-placed'),
  CONSTRAINT outbound_attempts_not_placed_never_executed CHECK (result IS DISTINCT FROM 'not-placed' OR placement = 'never-executed'),
  CONSTRAINT outbound_attempts_result_ends CHECK ((result IS NULL) = (ended_at IS NULL)),
  CONSTRAINT outbound_attempts_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  -- The caller ID is one of THIS client's numbers (the fence re-reads the driver).
  CONSTRAINT outbound_attempts_line_in_scope_fk FOREIGN KEY (from_number_id, tenant_id, client_id)
    REFERENCES numbers (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT outbound_attempts_session_in_tenant_fk FOREIGN KEY (agent_session_id, tenant_id)
    REFERENCES agent_sessions (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT outbound_attempts_leg_in_interaction_fk FOREIGN KEY (leg_id, interaction_id)
    REFERENCES legs (id, interaction_id) ON DELETE RESTRICT
);
CREATE INDEX outbound_attempts_client_idx ON outbound_attempts (client_id, created_at);
CREATE INDEX outbound_attempts_session_idx ON outbound_attempts (agent_session_id, created_at);
CREATE INDEX outbound_attempts_open_idx ON outbound_attempts (placement, created_at) WHERE ended_at IS NULL;

-- `legs.attempt_id` (0003) names the attempt a customer leg originates for.
ALTER TABLE legs ADD CONSTRAINT legs_attempt_fk FOREIGN KEY (attempt_id) REFERENCES outbound_attempts (id) ON DELETE RESTRICT;
ALTER TABLE call_admissions ADD CONSTRAINT call_admissions_attempt_fk FOREIGN KEY (attempt_id) REFERENCES outbound_attempts (id) ON DELETE RESTRICT;

CREATE SEQUENCE suppression_version_seq;
CREATE TABLE suppression_entries (
  id text PRIMARY KEY, -- sup_
  -- Rising with every entry: an admission records the highest it read.
  version bigint NOT NULL DEFAULT nextval('suppression_version_seq') UNIQUE,
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  scope text NOT NULL,
  scope_id text NOT NULL,
  e164 text NOT NULL,
  source text NOT NULL,
  reason text,
  added_by text REFERENCES users(id) ON DELETE RESTRICT,
  -- The recording that holds the objection (POPIA 2025 regulations), where there is one.
  interaction_id text REFERENCES interactions(id) ON DELETE RESTRICT,
  effective_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz,
  removed_at timestamptz,
  removed_by text REFERENCES users(id) ON DELETE RESTRICT,
  CONSTRAINT suppression_entries_scope_check CHECK (scope IN ('tenant', 'client', 'campaign')),
  CONSTRAINT suppression_entries_tenant_scope CHECK (scope <> 'tenant' OR scope_id = tenant_id),
  CONSTRAINT suppression_entries_e164_check CHECK (e164 ~ '^\+[1-9][0-9]{6,14}$'),
  CONSTRAINT suppression_entries_source_check CHECK (source IN ('objection', 'fennec', 'tenant-block', 'registry', 'import')),
  CONSTRAINT suppression_entries_removal_whole CHECK ((removed_at IS NULL) = (removed_by IS NULL))
);
CREATE INDEX suppression_entries_number_idx ON suppression_entries (tenant_id, e164);

CREATE FUNCTION suppression_entries_never_deleted() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'suppression entries are never deleted; set removed_at';
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER suppression_entries_never_deleted_trg
  BEFORE DELETE ON suppression_entries
  FOR EACH ROW EXECUTE FUNCTION suppression_entries_never_deleted();
