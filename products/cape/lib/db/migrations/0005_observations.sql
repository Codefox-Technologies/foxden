-- Cape Calls — 0005: the input side. `06` r2 §6.
-- Persist first, apply later: every provider callback lands in the inbox,
-- signature-verified, before anything reads its meaning. Provider identifiers
-- live only in `adapter_bindings` and the erasable raw store (ID-4).

CREATE TABLE adapter_connections (
  id text PRIMARY KEY,
  driver text NOT NULL,
  generation integer NOT NULL,
  state text NOT NULL DEFAULT 'connected',
  inventory_end_ordinal integer,
  inventory_complete text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT adapter_connections_state_check CHECK (state IN ('connected', 'disconnected')),
  CONSTRAINT adapter_connections_inventory_check CHECK (
    inventory_complete IS NULL OR inventory_complete IN ('yes', 'no')
  )
);

CREATE TABLE observation_inbox (
  id bigserial PRIMARY KEY,
  adapter_connection_id text NOT NULL,
  adapter_connection_generation integer NOT NULL,
  receive_ordinal integer NOT NULL,
  event_type text NOT NULL,
  -- OBS-24's per-event-type identity tuple. Deliberately NOT Twilio's
  -- I-Twilio-Idempotency-Token, which is documented as the way to DISTINGUISH
  -- retries and therefore changes between them (OBS-23).
  stable_key text NOT NULL,
  idempotency_token text,
  signature_verified text NOT NULL,
  raw_payload_ref text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  received_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz,
  CONSTRAINT observation_inbox_signature_check CHECK (signature_verified IN ('yes', 'no')),
  CONSTRAINT observation_inbox_state_check CHECK (state IN ('pending', 'applied', 'quarantined', 'refused')),
  -- Authenticate before anything else looks at the content. An unverified
  -- delivery is kept — we want the forensics — but it is born `refused` and can
  -- never be processed, because the only thing we know about it is that it did
  -- not come from the provider.
  CONSTRAINT observation_inbox_unverified_is_refused CHECK (
    signature_verified = 'yes' OR state = 'refused'
  ),
  -- The state and its timestamp are one fact. `applied` with no time says the
  -- application was never recorded; a time on a `refused` or `quarantined` row
  -- says something applied a delivery that by definition was not applied.
  CONSTRAINT observation_inbox_applied_state_is_timed CHECK (
    (state = 'applied') = (applied_at IS NOT NULL)
  )
);
-- The dedupe slot belongs to AUTHENTICATED deliveries only.
--
-- A plain unique index on `stable_key` would let anyone who can guess a key —
-- and the Twilio keys are (CallSid, CallStatus, SequenceNumber), not secrets —
-- post an unsigned request first and take the slot, so the genuine callback
-- arrives, collides, and is dropped as a duplicate. Authenticate, then
-- deduplicate: an unverified row is refused and holds nothing.
CREATE UNIQUE INDEX observation_inbox_stable_key_idx
  ON observation_inbox (stable_key)
  WHERE signature_verified = 'yes';
CREATE INDEX observation_inbox_pending_idx ON observation_inbox (state, id);
-- `receiveOrdinal` is strictly increasing within (connection, generation) —
-- OBS-6 calls it "the only ordering an adapter can guarantee", and a repeated
-- ordinal would take that away too.
CREATE UNIQUE INDEX observation_inbox_receive_idx
  ON observation_inbox (adapter_connection_id, adapter_connection_generation, receive_ordinal);

CREATE TABLE observations (
  id text PRIMARY KEY,
  -- Independent references accept tenant A with a client of B. The composite
  -- key below is the one that matters; the standalone tenant reference stays
  -- because the pair is skipped when the client is NULL (MATCH SIMPLE), and an
  -- unattributed observation has neither.
  tenant_id text REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text,
  ownership_state text NOT NULL,
  adapter_connection_id text NOT NULL,
  adapter_connection_generation integer NOT NULL,
  node_generation text,
  receive_ordinal integer NOT NULL,
  sequence_scope_id text,
  sequence_in_scope integer,
  type text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  provider_time timestamptz,
  received_at timestamptz NOT NULL,
  applied_at timestamptz,
  timing_quality text NOT NULL,
  -- The uncertainty of THIS FACT's timing (OBS-16), which exists only when the
  -- fact was timed in our own clock domain.
  error_bound_ms integer,
  clock_quality text NOT NULL,
  -- The receiving HOST's own clock error (`06` §6.1 `clockQuality` "plus its
  -- own errorBoundMs"). A separate column because it answers a different
  -- question: one describes the measurement, the other the ruler. Collapsing
  -- them loses the case OBS-20 cares about — a locally timed fact on a host
  -- whose clock is unsynced.
  clock_error_bound_ms integer,
  -- B4: the inbox row this was minted from. One logical occurrence gets one
  -- `obs_`, and after a crash mid-apply the retry must find the observation it
  -- already minted rather than mint a second one for the same delivery.
  inbox_id bigint REFERENCES observation_inbox(id) ON DELETE RESTRICT,
  interaction_id text,
  leg_id text,
  media_session_id text,
  recording_id text,
  -- A recording callback names a provider FILE, which is a SEGMENT (`rsg_`),
  -- not the whole recording plan — `05` RP-8 maps the two separately, and a
  -- recording spanning several files would otherwise have nowhere to put the
  -- second one.
  recording_segment_id text,
  fork_id text,
  attempt_id text,
  agent_session_id text,
  agent_session_generation integer,
  admission_id text,
  causing_operation_id text,
  causing_command_id text,
  causing_submission_id text,
  generations_echoed jsonb,
  raw_cause text,
  cause_class text,
  completeness text NOT NULL,
  inferred_from text,
  bound_earliest timestamptz,
  bound_latest timestamptz,
  initiator text NOT NULL DEFAULT 'unknown',
  source text NOT NULL,
  raw_payload_ref text NOT NULL,
  CONSTRAINT observations_ownership_check CHECK (ownership_state IN ('attributed', 'unattributed')),
  -- OBS-2: an adapter must not guess a scope, in both directions. `06` §6.1
  -- permits a null scope ONLY with
  -- `ownershipState: unattributed`, so `attributed` with nothing filled in is
  -- just as wrong as `unattributed` with a tenant: one is a guess written down,
  -- the other is a claim of knowledge nobody has.
  CONSTRAINT observations_scope_matches_ownership CHECK (
    (ownership_state = 'attributed' AND tenant_id IS NOT NULL AND client_id IS NOT NULL)
    OR (ownership_state = 'unattributed' AND tenant_id IS NULL AND client_id IS NULL)
  ),
  -- OBS-3: an unattributed observation is quarantined. It must not be applied
  -- to any tenant's state — and `applied_at` is the record of having done so.
  CONSTRAINT observations_unattributed_is_never_applied CHECK (
    ownership_state = 'attributed' OR applied_at IS NULL
  ),
  CONSTRAINT observations_timing_check CHECK (timing_quality IN ('local', 'provider-asserted', 'unknown')),
  -- OBS-16: only a fact timed in our own clock domain has a real error bound,
  -- and a measured bound is a magnitude — no measurement justifies a negative.
  CONSTRAINT observations_error_bound_only_local CHECK (
    error_bound_ms IS NULL OR (timing_quality = 'local' AND error_bound_ms >= 0)
  ),
  CONSTRAINT observations_clock_error_bound_nonnegative CHECK (
    clock_error_bound_ms IS NULL OR clock_error_bound_ms >= 0
  ),
  CONSTRAINT observations_clock_check CHECK (clock_quality IN ('synced', 'unsynced', 'unknown')),
  CONSTRAINT observations_completeness_check CHECK (
    completeness IN ('observed', 'inferred', 'bounded', 'unknown')
  ),
  -- OBS-17: a bound needs TWO real anchors. With one, the value is `unknown`,
  -- never a manufactured interval — and an interval that ends before it starts
  -- is not a bound at all. Note what SQL cannot see: that the two timestamps
  -- came from two REAL anchors rather than from one anchor and an assumption.
  -- The normalizer owns that; these columns only refuse the shapes that are
  -- wrong on their face.
  CONSTRAINT observations_bound_needs_two_anchors CHECK (
    (bound_earliest IS NULL AND bound_latest IS NULL)
    OR (bound_earliest IS NOT NULL AND bound_latest IS NOT NULL AND bound_earliest <= bound_latest)
  ),
  -- A fact whose completeness claims a bound must carry one.
  CONSTRAINT observations_bounded_carries_its_bound CHECK (
    completeness <> 'bounded' OR bound_earliest IS NOT NULL
  ),
  CONSTRAINT observations_initiator_check CHECK (
    initiator IN ('customer', 'agent', 'system', 'external', 'unknown')
  ),
  CONSTRAINT observations_source_check CHECK (
    source IN ('provider-event', 'provider-fetch', 'inventory', 'softphone', 'executor', 'node-journal')
  ),
  CONSTRAINT observations_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
    REFERENCES clients (id, tenant_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX observations_inbox_idx ON observations (inbox_id) WHERE inbox_id IS NOT NULL;
CREATE INDEX observations_interaction_idx ON observations (interaction_id, received_at);
CREATE INDEX observations_command_idx ON observations (causing_command_id);
CREATE INDEX observations_unattributed_idx ON observations (ownership_state, received_at);

-- ID-4: the one place a Twilio SID or an ARI id is allowed to exist.
CREATE TABLE adapter_bindings (
  id text PRIMARY KEY,
  driver text NOT NULL,
  our_id text NOT NULL,
  our_kind text NOT NULL,
  provider_id text NOT NULL,
  -- Which provider account (or, later, which node) this identifier belongs to.
  -- A Twilio SID is unique within an account, and this product runs a
  -- subaccount per environment, so the account is part of the identity — but it
  -- is provider identity, so it stays in this table and never reaches an ACD id
  -- (ID-4).
  provider_scope text NOT NULL,
  -- What created the binding, for correlating a late callback against the
  -- request that caused it (`05` EX-17).
  created_by_command_id text,
  created_by_observation_id text,
  state text NOT NULL DEFAULT 'live',
  bound_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  CONSTRAINT adapter_bindings_state_check CHECK (state IN ('live', 'ended', 'unknown')),
  CONSTRAINT adapter_bindings_kind_check CHECK (
    our_kind IN ('leg', 'media_session', 'recording', 'recording_segment', 'fork', 'sequence_scope')
  )
);
CREATE UNIQUE INDEX adapter_bindings_provider_idx
  ON adapter_bindings (driver, provider_scope, provider_id, our_kind);
CREATE INDEX adapter_bindings_our_idx ON adapter_bindings (our_id);

CREATE TABLE raw_payloads (
  id text PRIMARY KEY,
  driver text NOT NULL,
  kind text NOT NULL,
  body jsonb,
  headers jsonb,
  erased_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT raw_payloads_kind_check CHECK (kind IN ('webhook', 'response', 'inventory'))
);
CREATE INDEX raw_payloads_created_idx ON raw_payloads (created_at);
