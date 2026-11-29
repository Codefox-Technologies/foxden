-- Cape Calls — 0006: recording profiles, recordings and segments. `05` v3 §5.
-- A profile is a typed capability per driver AND per topology, and one without
-- an `evidence_ref` is `unknown`, which behaves as `no`: nothing is recorded in
-- production under an undeclared profile (RP-1).

CREATE TABLE recording_profiles (
  id text PRIMARY KEY,
  driver text NOT NULL,
  label text NOT NULL,
  -- RP-3: the exact topologies this profile covers. An agent-first conference
  -- mixes the customer with every later participant on channel 2, and no
  -- channel map can unmix that audio, so profile A never covers one.
  topologies text[] NOT NULL DEFAULT '{}',
  declared_channels integer NOT NULL,
  channel_identity text NOT NULL,
  captures_hold text NOT NULL,
  pausable text NOT NULL,
  stoppable text NOT NULL,
  capture_stop_mechanism text NOT NULL,
  start_boundary text NOT NULL,
  processing_region text,
  encryption_compatible text NOT NULL DEFAULT 'unknown',
  external_storage_compatible text NOT NULL DEFAULT 'unknown',
  evidence_ref text,
  declared_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recording_profiles_channel_identity_check CHECK (
    channel_identity IN ('guaranteed', 'join-order-derived', 'none')
  ),
  CONSTRAINT recording_profiles_stop_mechanism_check CHECK (
    capture_stop_mechanism IN ('stop', 'permanent-pause', 'terminate-resource')
  ),
  CONSTRAINT recording_profiles_start_boundary_check CHECK (
    start_boundary IN ('answer', 'join', 'first-audio')
  )
);

CREATE TABLE recordings (
  id text PRIMARY KEY,
  interaction_id text NOT NULL REFERENCES interactions(id) ON DELETE RESTRICT,
  profile_id text NOT NULL REFERENCES recording_profiles(id) ON DELETE RESTRICT,
  mode text NOT NULL,
  policy_version text NOT NULL,
  notice_requirement text NOT NULL,
  notice_evidence jsonb NOT NULL DEFAULT '[]'::jsonb,
  capture_start_rule text NOT NULL DEFAULT 'notice-first',
  capture_paths jsonb NOT NULL DEFAULT '[]'::jsonb,
  renditions jsonb NOT NULL DEFAULT '[]'::jsonb,
  retention_class text NOT NULL,
  legal_hold text NOT NULL DEFAULT 'no',
  state text NOT NULL DEFAULT 'planned',
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recordings_mode_check CHECK (mode IN ('none', 'auto', 'on_demand')),
  CONSTRAINT recordings_legal_hold_check CHECK (legal_hold IN ('yes', 'no')),
  -- FX-13 / ruling 21: `capture-refused-unverified` is a real state, not a
  -- transient. While a recording is in it, the activity the refusal was granted
  -- for does not continue.
  CONSTRAINT recordings_state_check CHECK (
    state IN ('planned', 'capturing', 'paused', 'stopped', 'capture-refused-unverified', 'imported', 'failed')
  )
);
CREATE INDEX recordings_interaction_idx ON recordings (interaction_id);

CREATE TABLE recording_segments (
  id text PRIMARY KEY,
  recording_id text NOT NULL REFERENCES recordings(id) ON DELETE RESTRICT,
  profile_id text NOT NULL REFERENCES recording_profiles(id) ON DELETE RESTRICT,
  declared_channels integer NOT NULL,
  channel_map jsonb NOT NULL,
  participant_timeline jsonb NOT NULL DEFAULT '[]'::jsonb,
  pause_spans jsonb NOT NULL DEFAULT '[]'::jsonb,
  agent_segment_id text,
  capture_started_at timestamptz,
  capture_stop_boundary text,
  capture_stop_verified text NOT NULL DEFAULT 'unknown',
  import_state text NOT NULL DEFAULT 'pending',
  storage_key text,
  sha256 text,
  duration_ms integer,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT recording_segments_stop_verified_check CHECK (capture_stop_verified IN ('yes', 'no', 'unknown')),
  -- RC-5: `attribution_suspect` goes to a worklist. It never deletes audio.
  CONSTRAINT recording_segments_import_state_check CHECK (
    import_state IN ('pending', 'imported', 'attribution_suspect', 'quarantined', 'failed')
  )
);
CREATE INDEX recording_segments_recording_idx ON recording_segments (recording_id);
