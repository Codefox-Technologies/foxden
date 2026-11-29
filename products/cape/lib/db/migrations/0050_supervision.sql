-- Cape Calls — 0050: a team lead listens, whispers, barges (plan 04 Phase 4, stage 5e; `05` v3 SV-1 … SV-4; `02` TX-10,
-- CV-3; `03` §2.6; founder decision D3/D14 — agents are told when a lead listens, by default).
--
-- The lead's browser places its own WebRTC call, through the same parked-call agent-join route an agent's does, on a
-- join token minted to a MONITOR session (never an agent session), and is answered with a muted join: listen. Whisper
-- and barge are participant updates (Telnyx TeXML `Muted` / `Coaching` / `CallSidToCoach`), each proven by reading the
-- participant back.
--
--  1. `monitor_sessions` (`mon_`): a lead's authority to be in one call as a monitor — like `agent_sessions`, a
--     generation, one active per user. It ends with its supervision.
--  2. `join_tokens`: a token names EXACTLY ONE of an agent session or a monitor session (the CHECK says which, with
--     `IS NULL` tests only — a CHECK that evaluates to NULL passes); `agent_session_id` becomes nullable for it.
--  3. `supervisions` (`spv_`): one monitoring of one call by one lead — the mode asked (`mode`) and the mode the
--     provider's read-back proved (`applied_mode`), the lead's leg once joined, the agent a whisper coaches, when the
--     agent was first shown the notice (`agent_notified_at`, `agent_notified_mode`), and why it ended. One open per
--     monitor session; at most one whisperer or barger per call (`03` §2.6), any number of listeners.
--  4. `clients.monitoring_notice`: `always` (the default — the agent is told whenever a lead listens) or
--     `silent-listen-allowed`, which an admin may choose only with a written confirmation that the client's agents
--     were told (POPIA monitoring disclosure). Whisper and barge always tell the agent, whatever this says.
--  5. `recording_profiles.captures_whisper` (SV-3): whether a coach's whisper can be in the recording. Profile B records
--     the customer's own leg — channel 2 is what the CUSTOMER hears — and a whisper is heard by the coached agent only
--     (Telnyx: "the participant being coached is the only participant who can hear the participant who is coaching"),
--     so on `telnyx-b-customer-leg` it is `no`; the harness's `supervise` scenario measures it on channel 2. Twilio's
--     stays `unknown` (XP-21; ruling 18), which behaves as `no`.

CREATE TABLE monitor_sessions (
  id text PRIMARY KEY, -- mon_
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
  user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  generation integer NOT NULL,
  state text NOT NULL DEFAULT 'active',
  user_agent text,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  ended_at timestamptz,
  CONSTRAINT monitor_sessions_state_check CHECK (state IN ('active', 'ended')),
  CONSTRAINT monitor_sessions_ended_check CHECK ((state = 'ended') = (ended_at IS NOT NULL)),
  CONSTRAINT monitor_sessions_generation_positive CHECK (generation > 0),
  -- What a join token and a supervision reference, so neither can name another tenant's call.
  CONSTRAINT monitor_sessions_id_tenant_key UNIQUE (id, tenant_id),
  CONSTRAINT monitor_sessions_user_generation_key UNIQUE (user_id, generation)
);
CREATE UNIQUE INDEX monitor_sessions_one_active_idx ON monitor_sessions (user_id) WHERE state = 'active';

ALTER TABLE join_tokens ALTER COLUMN agent_session_id DROP NOT NULL;
ALTER TABLE join_tokens ALTER COLUMN agent_session_generation DROP NOT NULL;
ALTER TABLE join_tokens ADD COLUMN monitor_session_id text;
ALTER TABLE join_tokens ADD COLUMN monitor_session_generation integer;
ALTER TABLE join_tokens ADD CONSTRAINT join_tokens_monitor_in_tenant_fk FOREIGN KEY (monitor_session_id, tenant_id)
  REFERENCES monitor_sessions (id, tenant_id) ON DELETE RESTRICT;
ALTER TABLE join_tokens ADD CONSTRAINT join_tokens_exactly_one_session CHECK (
  (agent_session_id IS NOT NULL AND agent_session_generation IS NOT NULL AND monitor_session_id IS NULL AND monitor_session_generation IS NULL)
  OR (agent_session_id IS NULL AND agent_session_generation IS NULL AND monitor_session_id IS NOT NULL AND monitor_session_generation IS NOT NULL));

CREATE TABLE supervisions (
  id text PRIMARY KEY, -- spv_ (plan 04 says `sup_`, which a do-not-call entry already is)
  tenant_id text NOT NULL,
  client_id text NOT NULL REFERENCES clients(id) ON DELETE RESTRICT,
  interaction_id text NOT NULL,
  lead_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  monitor_session_id text NOT NULL,
  monitor_session_generation integer NOT NULL,
  -- The agent whose card the lead pressed (the strip names them first).
  target_user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  join_token_id text REFERENCES join_tokens(id) ON DELETE RESTRICT,
  -- The lead's own leg (role `supervisor`), once its join was decided.
  leg_id text,
  -- The agent leg a whisper coaches; set while the mode asked is `whisper`.
  coach_leg_id text,
  mode text NOT NULL,
  mode_asked_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  -- The `member.set` command carrying `mode` (null for the join's own listen, and for a mode asked before the join).
  mode_command_id text,
  -- What the participant read-back proved, and when (our clock). Null until the join's first proof.
  applied_mode text,
  applied_at timestamptz,
  started_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  joined_at timestamptz,
  -- The first time an agent on the call was shown the notice for `agent_notified_mode` (the status poll's delivery), and
  -- every such first delivery in order (`[{mode, at}]`): the record that the agent was told, which the engine's sweep
  -- logs as `supervision.agent_notified` events.
  agent_notified_at timestamptz,
  agent_notified_mode text,
  agent_notices jsonb NOT NULL DEFAULT '[]'::jsonb,
  -- The system's own last mode change (a whisper dropped to listen when the coached agent left).
  dropped_at timestamptz,
  dropped_reason text,
  ended_at timestamptz,
  end_reason text,
  end_detail text,
  CONSTRAINT supervisions_mode_check CHECK (mode IN ('listen', 'whisper', 'barge')),
  CONSTRAINT supervisions_applied_mode_check CHECK (applied_mode IS NULL OR applied_mode IN ('listen', 'whisper', 'barge')),
  CONSTRAINT supervisions_notified_mode_check CHECK (agent_notified_mode IS NULL OR agent_notified_mode IN ('listen', 'whisper', 'barge')),
  CONSTRAINT supervisions_notices_array CHECK (jsonb_typeof(agent_notices) = 'array'),
  CONSTRAINT supervisions_end_reason_check CHECK (end_reason IS NULL OR end_reason IN ('stopped', 'call-ended', 'lead-left', 'scope_recheck',
    'external_transfer', 'sensitive_pause', 'superseded', 'join_failed')),
  CONSTRAINT supervisions_ended_check CHECK ((ended_at IS NULL) = (end_reason IS NULL)),
  CONSTRAINT supervisions_applied_check CHECK ((applied_mode IS NULL) = (applied_at IS NULL)),
  CONSTRAINT supervisions_dropped_check CHECK ((dropped_at IS NULL) = (dropped_reason IS NULL)),
  -- A whisper asked for names whom it coaches (`mode` is NOT NULL, so this never evaluates to NULL).
  CONSTRAINT supervisions_whisper_coaches CHECK (mode <> 'whisper' OR coach_leg_id IS NOT NULL),
  CONSTRAINT supervisions_interaction_in_tenant_fk FOREIGN KEY (interaction_id, tenant_id) REFERENCES interactions (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supervisions_monitor_in_tenant_fk FOREIGN KEY (monitor_session_id, tenant_id) REFERENCES monitor_sessions (id, tenant_id) ON DELETE RESTRICT,
  CONSTRAINT supervisions_leg_in_interaction_fk FOREIGN KEY (leg_id, interaction_id) REFERENCES legs (id, interaction_id) ON DELETE RESTRICT,
  CONSTRAINT supervisions_coach_in_interaction_fk FOREIGN KEY (coach_leg_id, interaction_id) REFERENCES legs (id, interaction_id) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX supervisions_one_open_per_session_idx ON supervisions (monitor_session_id) WHERE ended_at IS NULL;
-- `03` §2.6 / TX-10: one whisperer or barger per call; listeners are unlimited.
CREATE UNIQUE INDEX supervisions_one_coach_per_call_idx ON supervisions (interaction_id) WHERE ended_at IS NULL AND mode IN ('whisper', 'barge');
CREATE INDEX supervisions_interaction_idx ON supervisions (interaction_id, started_at);
CREATE INDEX supervisions_lead_idx ON supervisions (lead_user_id, started_at DESC);

ALTER TABLE clients ADD COLUMN monitoring_notice text NOT NULL DEFAULT 'always';
ALTER TABLE clients ADD COLUMN monitoring_disclosure_confirmed_by text REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE clients ADD COLUMN monitoring_disclosure_confirmed_at timestamptz;
ALTER TABLE clients ADD COLUMN monitoring_disclosure_text text;
ALTER TABLE clients ADD CONSTRAINT clients_monitoring_notice_check CHECK (monitoring_notice IN ('always', 'silent-listen-allowed'));
-- D3: silent listening only on a written confirmation, kept with who gave it and when.
ALTER TABLE clients ADD CONSTRAINT clients_silent_listen_confirmed CHECK (monitoring_notice = 'always'
  OR (monitoring_disclosure_confirmed_by IS NOT NULL AND monitoring_disclosure_confirmed_at IS NOT NULL
    AND monitoring_disclosure_text IS NOT NULL AND char_length(monitoring_disclosure_text) BETWEEN 20 AND 500));

ALTER TABLE recording_profiles ADD COLUMN captures_whisper text NOT NULL DEFAULT 'unknown';
ALTER TABLE recording_profiles ADD CONSTRAINT recording_profiles_captures_whisper_check CHECK (captures_whisper IN ('yes', 'no', 'unknown'));
UPDATE recording_profiles SET captures_whisper = 'no' WHERE id = 'telnyx-b-customer-leg';
