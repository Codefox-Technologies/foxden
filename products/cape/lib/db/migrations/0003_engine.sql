-- Cape Calls — 0003: the call engine's own state. The append-only event log that
-- everything else projects from (`00` §1.4), the interaction/leg/media-session
-- triple, the admission table that authorises every join (`06` r2 ADM-1), the
-- revision+barrier registry the executor fences against (REV-1, FX-11), and the
-- two token kinds a browser or a provider presents to get in.

-- A decision transaction: one pass of the engine, committing its events, its
-- intents and its reservation holds together (CMD-2, `05` EX-2).
--
-- It exists because the executor needs an order and `06` ID-9 takes away the
-- two obvious ones: ids are random by design, and `created_at` is identical to
-- the microsecond for every command of one transaction. `seq` is that order.
--
-- `seq` is allocation order, and allocation order equals commit order ONLY
-- while decision transactions do not overlap. That is not free: the engine
-- takes the active `engine_leases` row FOR UPDATE for the length of each
-- decision, so the single writer is serialised against itself as well as
-- fenced against a deposed one. Without that lock two concurrent decisions can
-- commit out of sequence and this column quietly means nothing — which is why
-- it is written here rather than assumed from "there is one engine".
CREATE TABLE decisions (
  seq bigserial PRIMARY KEY,
  id text NOT NULL UNIQUE,
  leader_epoch integer NOT NULL,
  -- `now()` is transaction-START time in Postgres, not the commit instant. Read
  -- it as "when this decision began", never as the moment it became visible;
  -- `seq` is what orders decisions, and this column is for humans.
  started_at timestamptz NOT NULL DEFAULT now()
);

-- The append-only log everything else projects from (`00` §1.4).
--
-- `log_position` is the order, because `06` ID-9 makes ids random on purpose.
-- Like `decisions.seq` it is allocation order, and it means commit order only
-- because the engine serialises its decision transactions — the same caveat,
-- stated once above.
--
-- The envelope is deliberately larger than "type + payload". The full per-stream
-- catalogue is M1 (`02` §10.2), but a Day-1 fact recorded without its causation,
-- its generations and the uncertainty of its timing cannot be replayed or used
-- as gate evidence afterwards, and M0 exists precisely to produce evidence.
CREATE TABLE call_events (
  log_position bigserial PRIMARY KEY,
  id text NOT NULL UNIQUE,
  -- The envelope's own version, so a replay knows which shape it is reading.
  envelope_version integer NOT NULL DEFAULT 1,
  decision_seq bigint REFERENCES decisions(seq) ON DELETE RESTRICT,
  -- A composite foreign key is SKIPPED when any of its columns is NULL (MATCH
  -- SIMPLE), so the client/tenant pair below protects nothing on a tenant-only
  -- event. THIS reference is what keeps those honest.
  tenant_id text REFERENCES tenants(id) ON DELETE RESTRICT,
  client_id text,
  interaction_id text,
  type text NOT NULL,
  payload jsonb NOT NULL,
  leader_epoch integer NOT NULL,
  -- Causation: what made this event happen. All three are optional and none is
  -- ever fabricated — an engine-initiated decision has no causing observation,
  -- and an unsolicited observation has no causing command (OBS-1, GEN-3).
  caused_by_observation_id text,
  caused_by_command_id text,
  caused_by_operation_id text,
  -- The generations in force at commit, carried so a replay can tell a fact
  -- about the current owner from one about a superseded one.
  routing_generation integer,
  agent_session_generation integer,
  -- Three different times, kept apart because conflating them is how a
  -- provider's clock ends up inside one of our thresholds (OBS-16 … OBS-18).
  --
  -- `occurred_at` is when the world changed — NULLABLE and with NO DEFAULT,
  -- which is the whole point. A default of `now()` would answer "when did this
  -- happen?" with "when we got round to writing it down", and `timing_quality`
  -- defaulting to `local` would then stamp that substitution as a fact timed on
  -- our own clock. For a provider-derived event both are false, and OBS-12 is
  -- explicit that an end time is never invented. An event with no usable
  -- occurrence says so.
  --
  -- `recorded_at` is when we wrote it, which we always know.
  -- `engine_applied_at` is when the ACD applied the causing observation, which
  -- OBS-22 makes the anchor for timers (the orphan clock starts there). It is
  -- deliberately NOT "when a projection consumed this row": a projector that
  -- lags or replays must never move a timer that has already started.
  occurred_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT now(),
  engine_applied_at timestamptz,
  timing_quality text NOT NULL DEFAULT 'unknown',
  error_bound_ms integer,
  completeness text NOT NULL DEFAULT 'unknown',
  bound_earliest timestamptz,
  bound_latest timestamptz,
  CONSTRAINT call_events_scope_pair CHECK (
    (tenant_id IS NULL AND client_id IS NULL) OR tenant_id IS NOT NULL
  ),
  CONSTRAINT call_events_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
    REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  -- An event about an interaction is an event about that interaction's client.
  -- (The reference to `interactions` itself is added at the foot of this file:
  -- the table is created below.)
  CONSTRAINT call_events_interaction_implies_client CHECK (
    interaction_id IS NULL OR client_id IS NOT NULL
  ),
  CONSTRAINT call_events_timing_check CHECK (timing_quality IN ('local', 'provider-asserted', 'unknown')),
  CONSTRAINT call_events_completeness_check CHECK (
    completeness IN ('observed', 'inferred', 'bounded', 'unknown')
  ),
  -- The same rules as the observation envelope, because they are the same
  -- rules: a timing quality of `unknown` cannot carry a time it vouches for,
  -- and a bound needs two anchors in the right order (OBS-17).
  CONSTRAINT call_events_unknown_timing_has_no_time CHECK (
    timing_quality <> 'unknown' OR occurred_at IS NULL
  ),
  CONSTRAINT call_events_bound_needs_two_anchors CHECK (
    (bound_earliest IS NULL AND bound_latest IS NULL)
    OR (bound_earliest IS NOT NULL AND bound_latest IS NOT NULL AND bound_earliest <= bound_latest)
  ),
  CONSTRAINT call_events_bounded_carries_its_bound CHECK (
    completeness <> 'bounded' OR bound_earliest IS NOT NULL
  ),
  CONSTRAINT call_events_error_bound_only_local CHECK (
    error_bound_ms IS NULL OR (timing_quality = 'local' AND error_bound_ms >= 0)
  ),
  CONSTRAINT call_events_payload_is_object CHECK (jsonb_typeof(payload) = 'object')
);
CREATE INDEX call_events_interaction_idx ON call_events (interaction_id, log_position);
CREATE INDEX call_events_type_idx ON call_events (type, log_position);

CREATE TABLE interactions (
  id text PRIMARY KEY,
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  direction text NOT NULL,
  state text NOT NULL DEFAULT 'live',
  routing_generation integer NOT NULL DEFAULT 1,
  outcome text,
  unresolved_execution text NOT NULL DEFAULT 'no',
  started_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  CONSTRAINT interactions_direction_check CHECK (direction IN ('inbound', 'outbound')),
  CONSTRAINT interactions_state_check CHECK (state IN ('live', 'closed')),
  CONSTRAINT interactions_unresolved_check CHECK (unresolved_execution IN ('no', 'yes')),
  CONSTRAINT interactions_client_in_tenant_fk FOREIGN KEY (client_id, tenant_id)
    REFERENCES clients (id, tenant_id) ON DELETE RESTRICT,
  -- What a command references, so an intent cannot name an interaction from
  -- another tenant (FX-18, Scope).
  CONSTRAINT interactions_id_tenant_key UNIQUE (id, tenant_id),
  -- The whole ownership triple, so an operation or a command cannot name this
  -- interaction under a DIFFERENT client of the same tenant — the mismatch a
  -- pair of two-column keys still lets through.
  CONSTRAINT interactions_id_scope_key UNIQUE (id, tenant_id, client_id)
);
CREATE INDEX interactions_scope_idx ON interactions (client_id, started_at);

CREATE TABLE legs (
  id text PRIMARY KEY,
  interaction_id text NOT NULL,
  -- Carried so the agent session can be required to be in the SAME tenant.
  -- Two independent references accept an agent of tenant B on a leg of an
  -- interaction owned by tenant A — a cross-tenant agent leg with every field
  -- individually valid (FX-18, Session authority). Tenant only, deliberately:
  -- one agent legitimately serves several clients inside a tenant.
  tenant_id text NOT NULL,
  role text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  attempt_id text,
  agent_session_id text,
  agent_session_generation integer,
  subject_ref text,
  end_cause text,
  -- OBS-21 / `9C` A4: a hangup we dispatched is an attempted action, not
  -- causation. Without correlated effect evidence this stays 'unknown'.
  end_initiator text NOT NULL DEFAULT 'unknown',
  started_at timestamptz NOT NULL DEFAULT now(),
  answered_at timestamptz,
  ended_at timestamptz,
  CONSTRAINT legs_role_check CHECK (role IN ('customer', 'agent', 'external', 'supervisor')),
  CONSTRAINT legs_state_check CHECK (state IN ('pending', 'ringing', 'answered', 'ended', 'unknown')),
  CONSTRAINT legs_initiator_check CHECK (end_initiator IN ('customer', 'agent', 'system', 'external', 'unknown')),
  CONSTRAINT legs_id_interaction_key UNIQUE (id, interaction_id),
  CONSTRAINT legs_interaction_in_tenant_fk FOREIGN KEY (interaction_id, tenant_id)
    REFERENCES interactions (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT legs_agent_in_tenant_fk FOREIGN KEY (agent_session_id, tenant_id)
    REFERENCES agent_sessions (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX legs_interaction_idx ON legs (interaction_id);

CREATE TABLE media_sessions (
  id text PRIMARY KEY,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  kind text NOT NULL,
  state text NOT NULL DEFAULT 'open',
  created_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  -- `06` §9.1 / `02` TX-1's four purposes, not three. `outbound-prejoin` is the
  -- one that cannot be aliased away: an agent bridged BEFORE the customer is
  -- the topology profile A can never record (RP-3), and it carries its own
  -- cleanup policy. Without the value, the agent-first E4/C7 tests would have
  -- to mislabel the session they exist to characterise.
  CONSTRAINT media_sessions_kind_check CHECK (
    kind IN ('main-customer', 'consult-internal', 'supervisor-only', 'outbound-prejoin')
  ),
  CONSTRAINT media_sessions_state_check CHECK (state IN ('open', 'ended')),
  -- What a join token references: a token may not name interaction A and a
  -- media session belonging to interaction B.
  CONSTRAINT media_sessions_id_interaction_key UNIQUE (id, interaction_id)
);
-- Legs are referenced with their interaction for the same reason.
CREATE INDEX media_sessions_interaction_idx ON media_sessions (interaction_id);

CREATE TABLE admissions (
  id text PRIMARY KEY,
  -- The interaction is carried explicitly so the session and the leg can both
  -- be required to belong to IT, rather than each merely existing somewhere.
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  media_session_id text NOT NULL,
  -- Nullable only for a member the adapter DISCOVERS unasked. A planned
  -- Participants-API origination already has an ACD-minted `leg_` before
  -- dispatch (ID-3, CMD-1) — it is the provider's SID that does not exist yet,
  -- and this column is not an excuse to delay our own identity until join.
  leg_id text,
  -- No foreign key: `operations` is created in 0004, and the reference is added
  -- there by ALTER TABLE rather than by reordering two migrations around one
  -- column.
  operation_id text NOT NULL,
  routing_generation integer NOT NULL,
  agent_session_generation integer,
  role text NOT NULL,
  state text NOT NULL DEFAULT 'pending',
  -- ADM-4. Mute is one-directional on Twilio (a muted member still hears the
  -- conference), so this is not isolation and must never be read as such —
  -- ES-30. Only confirmed termination releases a leg's capacity until E-3.
  mute_until_admitted text NOT NULL DEFAULT 'yes',
  created_at timestamptz NOT NULL DEFAULT now(),
  decided_at timestamptz,
  CONSTRAINT admissions_state_check CHECK (state IN ('pending', 'admitted', 'refused')),
  CONSTRAINT admissions_session_in_interaction_fk FOREIGN KEY (media_session_id, interaction_id)
    REFERENCES media_sessions (id, interaction_id) ON DELETE RESTRICT,
  CONSTRAINT admissions_leg_in_interaction_fk FOREIGN KEY (leg_id, interaction_id)
    REFERENCES legs (id, interaction_id) ON DELETE RESTRICT
);
CREATE INDEX admissions_session_idx ON admissions (media_session_id, state);
-- ADM-1 calls this table "the single authority on who may be a member", and an
-- authority that can hold `admitted` and `refused` for the same member at once
-- is not one — it is a coin toss decided by whichever query sorts first.
-- ONE decision per MEMBER, refusals included.
--
-- Excluding `refused` was the wrong reading: a refusal IS a decision, and an
-- `admitted` row beside a `refused` row for the same member is exactly the
-- ambiguity ADM-1 rules out. Supersession UPDATES the row; it never inserts a
-- competing one.
--
-- Keyed on the member, not the operation. One operation is not one member
-- (OP-1): a connect plan legitimately admits an agent leg and a customer leg
-- into one session under a single `opr_`, and an operation-wide key would make
-- the second admission unstorable. The provisional index below is
-- operation-keyed only for the unbound case — a member we do not yet have a
-- `leg_` for — and binding sets `leg_id` on that same row rather than adding
-- one.
CREATE UNIQUE INDEX admissions_one_per_leg_idx
  ON admissions (media_session_id, leg_id)
  WHERE leg_id IS NOT NULL;
CREATE UNIQUE INDEX admissions_one_provisional_per_operation_idx
  ON admissions (media_session_id, operation_id)
  WHERE leg_id IS NULL;

CREATE TABLE resources (
  id text PRIMARY KEY,
  kind text NOT NULL,
  current_revision integer NOT NULL DEFAULT 0,
  barrier_seq integer NOT NULL DEFAULT 0,
  -- No default, for FX-13's reason: recording capture state and a leg under an
  -- outstanding redirect are `last-writer-unsafe`, and a resource that inherits
  -- `ordinary` because nobody said otherwise is one a late provider write can
  -- silently revert while we call the refusal complete.
  conflict_class text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT resources_conflict_class_check CHECK (conflict_class IN ('ordinary', 'last-writer-unsafe')),
  CONSTRAINT resources_kind_check CHECK (kind IN ('interaction', 'media_session', 'leg', 'recording', 'fork')),
  -- Counters only ever go up (REV-1, FX-11).
  CONSTRAINT resources_counters_nonnegative CHECK (current_revision >= 0 AND barrier_seq >= 0)
);

CREATE TABLE join_tokens (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  interaction_id text NOT NULL,
  media_session_id text NOT NULL,
  tenant_id text NOT NULL,
  agent_session_id text NOT NULL,
  agent_session_generation integer NOT NULL,
  routing_generation integer NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT join_tokens_session_in_interaction_fk FOREIGN KEY (media_session_id, interaction_id)
    REFERENCES media_sessions (id, interaction_id) ON DELETE RESTRICT,
  CONSTRAINT join_tokens_interaction_in_tenant_fk FOREIGN KEY (interaction_id, tenant_id)
    REFERENCES interactions (id, tenant_id) ON DELETE RESTRICT,
  -- The token lets a BROWSER into a call. An agent session from another tenant
  -- would be a cross-tenant admission with every other field looking right.
  CONSTRAINT join_tokens_agent_in_tenant_fk FOREIGN KEY (agent_session_id, tenant_id)
    REFERENCES agent_sessions (id, tenant_id) ON DELETE RESTRICT
);
CREATE INDEX join_tokens_interaction_idx ON join_tokens (interaction_id);

-- OBS-24: a TwiML webhook is a request, not an event. Its idempotency is this
-- single-use, generation-bound token, and a second presentation is REFUSED
-- rather than deduplicated onto the first.
CREATE TABLE instruction_tokens (
  id text PRIMARY KEY,
  token_hash text NOT NULL UNIQUE,
  -- Standalone as well as composite, for the same MATCH SIMPLE reason: a token
  -- with no media session would otherwise skip the pair and could name an
  -- interaction that does not exist.
  interaction_id text REFERENCES interactions(id) ON DELETE RESTRICT,
  media_session_id text,
  routing_generation integer NOT NULL,
  plan jsonb NOT NULL,
  plan_revision integer NOT NULL,
  purpose text NOT NULL,
  expires_at timestamptz NOT NULL,
  spent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT instruction_tokens_purpose_check CHECK (purpose IN ('inbound', 'agent-join', 'originate', 'fallback')),
  CONSTRAINT instruction_tokens_session_in_interaction_fk FOREIGN KEY (media_session_id, interaction_id)
    REFERENCES media_sessions (id, interaction_id) ON DELETE RESTRICT,
  CONSTRAINT instruction_tokens_session_implies_interaction CHECK (
    media_session_id IS NULL OR interaction_id IS NOT NULL
  )
);
-- No "unspent" unique index: one on the primary key proves only that the
-- primary key is unique, which it already was. Single use is a PROPERTY OF THE
-- TRANSACTION that spends the token — one conditional update that sets
-- `spent_at` where it is still null and returns the row, so concurrent
-- presentations have exactly one winner. `lib/engine/tokens.ts` owns it; an
-- index here would only have looked like a guarantee.

-- A composite foreign key is SKIPPED when any of its columns is NULL (MATCH
-- SIMPLE), so `call_events`' client/tenant pair protects nothing on a
-- tenant-only event — which is why the standalone tenant reference stays. This
-- triple keeps an event's interaction inside the scope the event claims.
ALTER TABLE call_events
  ADD CONSTRAINT call_events_interaction_in_scope_fk
  FOREIGN KEY (interaction_id, tenant_id, client_id)
  REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT;
