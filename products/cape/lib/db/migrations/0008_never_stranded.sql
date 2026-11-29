-- Cape Calls — 0008: a caller is never stranded (`00` §2.4; `02` v4 §3.2,
-- §4.9 MW-1/MW-2/MW-6, §4.11; `05` v3 profile V).

-- Caller-facing messages are data on the number (`00` §5 puts the greeting
-- there too). NULL means the product's default wording (`lib/engine/voicemail.ts`).
ALTER TABLE numbers ADD COLUMN closed_message text;
ALTER TABLE numbers ADD COLUMN no_agents_message text;
ALTER TABLE numbers ADD COLUMN timeout_message text;

-- A queue visit (`02` §3.2): one live stay in the one M1 queue. `entered_at` is
-- the engine's pre-commit clock sample from the decision that admitted the
-- caller, so the max-wait clock can only run early, never late. MW-6's grace
-- applies only where `accepted_at` (the first accept committed while waiting)
-- is strictly before `entered_at + max_wait_seconds`, and never past
-- `entered_at + max_wait_seconds + grace_seconds`.
CREATE TABLE queue_visits (
  id text PRIMARY KEY, -- qvs_
  tenant_id text NOT NULL,
  client_id text NOT NULL,
  interaction_id text NOT NULL UNIQUE,
  entered_at timestamptz NOT NULL,
  max_wait_seconds integer NOT NULL,
  grace_seconds integer NOT NULL DEFAULT 10,
  -- 'default' | 'test-only-override' (CAPE_TEST_ONLY_MAX_WAIT_SECONDS). Recorded
  -- so no test-shortened visit can pass for a production one.
  max_wait_source text NOT NULL DEFAULT 'default',
  state text NOT NULL DEFAULT 'waiting',
  exit_reason text,
  next text,
  exited_at timestamptz,
  accepted_at timestamptz,
  -- The redirect that moved this caller to voicemail; attempts count only
  -- redirects that were never sent (refused at the fence), which alone may be
  -- decided again (`06` ES-11: a sent redirect is never repeated).
  redirect_command_id text,
  redirect_attempts integer NOT NULL DEFAULT 0,
  last_redirect_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT queue_visits_interaction_in_scope_fk FOREIGN KEY (interaction_id, tenant_id, client_id)
    REFERENCES interactions (id, tenant_id, client_id) ON DELETE RESTRICT,
  CONSTRAINT queue_visits_state_check CHECK (state IN ('waiting', 'left')),
  CONSTRAINT queue_visits_exit_reason_check CHECK (
    exit_reason IS NULL OR exit_reason IN ('answered', 'timed-out', 'abandoned', 'unknown')
  ),
  CONSTRAINT queue_visits_left_has_reason CHECK ((state = 'left') = (exit_reason IS NOT NULL AND exited_at IS NOT NULL)),
  CONSTRAINT queue_visits_max_wait_positive CHECK (max_wait_seconds > 0 AND grace_seconds >= 0),
  CONSTRAINT queue_visits_source_check CHECK (max_wait_source IN ('default', 'test-only-override'))
);
CREATE INDEX queue_visits_waiting_idx ON queue_visits (state, entered_at);

-- The caller's number, for the missed-call worklist (`02` §4.11). M1 stand-in
-- for the `pdr_` personal-data store (§10.1): one row per inbound interaction,
-- deletable on its own. A withheld number is a class, not an empty string.
CREATE TABLE caller_numbers (
  interaction_id text PRIMARY KEY REFERENCES interactions(id) ON DELETE CASCADE,
  number_class text NOT NULL,
  e164 text,
  CONSTRAINT caller_numbers_class_check CHECK (number_class IN ('presented', 'withheld')),
  CONSTRAINT caller_numbers_presented_has_number CHECK ((number_class = 'presented') = (e164 IS NOT NULL))
);

-- Profile V (`05` v3 §5.1): `<Record>`, one channel by construction [T26].
-- Declared `conditional [M1]`; its evidence is Twilio's own documentation,
-- verified 20 Sep 2026, and the import requests exactly one channel (RC-5, RD-1).
INSERT INTO recording_profiles (id, driver, label, topologies, declared_channels, channel_identity, captures_hold,
  pausable, stoppable, capture_stop_mechanism, start_boundary, processing_region, evidence_ref)
VALUES ('twilio-v-voicemail', 'twilio', 'V — voicemail mono', ARRAY['inbound-voicemail'], 1, 'none', 'no',
  'no', 'no', 'terminate-resource', 'first-audio', 'us1', '05 v3 §5.1 profile V, T26 (verified 2026-09-20)')
ON CONFLICT (id) DO NOTHING;
