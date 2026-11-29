-- Cape Calls — 0014: M1 admin (`00` §5 M1 admin and team-lead columns, M0.5's
-- policy/access-logging/retention row; `03` §2.7, §3.2–§3.6, §3.9).
--
--  1. Users: the product's three roles (agent, lead, admin) stored WITHOUT
--     forking the suite's membership vocabulary. `role` stays the shared
--     `admin | member` (`@codefox/shared/access`, pinned below by a CHECK);
--     "lead" is a product capability on a member, `team_lead`. So an admin is
--     `role = 'admin'`, a lead is `role = 'member' AND team_lead`, an agent is
--     `role = 'member' AND NOT team_lead`. An admin can already do everything a
--     lead can, so an admin with the flag would be two answers to one question:
--     the CHECK refuses it. Plus deactivation and invitations, the columns
--     `memberStatus` reads.
--  2. Numbers: record calls on/off per number (`03` §3.2, §3.9).
--  3. The queue: max wait, 30–600 s, default 120 (`02` K8 / MW-1). A visit
--     records where its max wait came from: `queue` (this setting) or the
--     test-only override, which still wins where it is set.
--  4. The recording policy, per tenant: record calls, the notice spoken before
--     the queue when recording is on, retention days (≥ 30). No row = the
--     defaults in `lib/admin/recording-policy.ts`.
--  5. Retention: a segment whose audio the retention job deleted keeps its
--     row, its hash and its manifest; only the file and its storage key go.
--  6. The access log (M0.5 "access logging"): who read or changed what, when,
--     from where. Append-only by convention; nothing in the product updates or
--     deletes a row.

ALTER TABLE users ADD COLUMN team_lead boolean NOT NULL DEFAULT false;
ALTER TABLE users ADD COLUMN deactivated_at timestamptz;
ALTER TABLE users ADD COLUMN invited_at timestamptz;
ALTER TABLE users ADD COLUMN invite_accepted_at timestamptz;
ALTER TABLE users ADD CONSTRAINT users_role_check CHECK (role IN ('admin', 'member'));
ALTER TABLE users ADD CONSTRAINT users_lead_is_member CHECK (NOT team_lead OR role = 'member');
ALTER TABLE users ADD CONSTRAINT users_accepted_after_invite CHECK (invite_accepted_at IS NULL OR invited_at IS NOT NULL);

-- The account an invitation sets up. Older rows (none in any database today)
-- carry only the email.
ALTER TABLE user_invites ADD COLUMN user_id text REFERENCES users(id) ON DELETE CASCADE;
ALTER TABLE user_invites ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE INDEX user_invites_user_idx ON user_invites (user_id);

ALTER TABLE numbers ADD COLUMN record_calls boolean NOT NULL DEFAULT true;

ALTER TABLE queues ADD COLUMN max_wait_seconds integer NOT NULL DEFAULT 120;
ALTER TABLE queues ADD CONSTRAINT queues_max_wait_bounds CHECK (max_wait_seconds BETWEEN 30 AND 600);

ALTER TABLE queue_visits DROP CONSTRAINT queue_visits_source_check;
ALTER TABLE queue_visits ADD CONSTRAINT queue_visits_source_check
  CHECK (max_wait_source IN ('default', 'queue', 'test-only-override'));

CREATE TABLE recording_policies (
  tenant_id text PRIMARY KEY REFERENCES tenants(id) ON DELETE RESTRICT,
  record_calls boolean NOT NULL DEFAULT true,
  notice_text text NOT NULL,
  retention_days integer NOT NULL DEFAULT 365,
  updated_by text REFERENCES users(id) ON DELETE RESTRICT,
  updated_at timestamptz NOT NULL DEFAULT now(),
  -- A bounded <Say> (`plan/voicemail.ts` PROMPT_MAX_CHARS): its TTS bound is its duration contract.
  CONSTRAINT recording_policies_notice_bounded CHECK (char_length(btrim(notice_text)) BETWEEN 1 AND 400),
  CONSTRAINT recording_policies_retention_floor CHECK (retention_days BETWEEN 30 AND 3650)
);

ALTER TABLE recording_segments ADD COLUMN deleted_at timestamptz;
ALTER TABLE recording_segments ADD COLUMN deleted_reason text;
ALTER TABLE recording_segments ADD CONSTRAINT recording_segments_deleted_reason_check
  CHECK (deleted_reason IS NULL OR deleted_reason IN ('retention'));
ALTER TABLE recording_segments ADD CONSTRAINT recording_segments_deleted_has_reason
  CHECK ((deleted_at IS NULL) = (deleted_reason IS NULL));
-- A deleted segment points at no file.
ALTER TABLE recording_segments ADD CONSTRAINT recording_segments_deleted_no_file
  CHECK (deleted_at IS NULL OR storage_key IS NULL);

CREATE TABLE access_log (
  id bigserial PRIMARY KEY,
  at timestamptz NOT NULL DEFAULT clock_timestamp(),
  user_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  action text NOT NULL,
  subject text NOT NULL,
  ip text,
  user_agent text,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  CONSTRAINT access_log_action_bounded CHECK (char_length(action) BETWEEN 1 AND 64),
  CONSTRAINT access_log_subject_bounded CHECK (char_length(subject) BETWEEN 1 AND 200),
  CONSTRAINT access_log_detail_object CHECK (jsonb_typeof(detail) = 'object')
);
CREATE INDEX access_log_user_idx ON access_log (user_id, id DESC);
