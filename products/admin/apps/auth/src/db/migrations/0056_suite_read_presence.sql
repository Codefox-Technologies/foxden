-- 0056_suite_read_presence: reading as a person needs that person.
--
-- A requester that reads whole transcripts as a person (Growth's studio, through `POST /api/suite/read-token`) now
-- says, with every mint call, who is there: the person's live suite session, their own tool call through the
-- gateway, or nobody. Its feed secret alone mints nothing (`modules/suite-read/presence.ts`). Two tables:
--
-- `suite_read_standing_grants`: when nobody is there (a routine), Admin mints only while the person keeps a standing
-- grant for that requester, made and taken back by that person alone on their profile's Connections tab. Taking it
-- back sets `revoked_at`; turning it on again is a new row, so the history of when a person allowed it stays. The
-- partial unique index keeps one live grant per person and requester.
--
-- `suite_sessions_ended`: the browser suite ids (`sid`, `modules/oidc/logout.ts`) a suite sign-out ended, so a
-- session a product still names after its person signed out is never presence again.
--
-- Additive only. Never edit an applied migration.

CREATE TABLE IF NOT EXISTS suite_read_standing_grants (
  id text PRIMARY KEY,
  identity_id text NOT NULL REFERENCES identities(id) ON DELETE CASCADE,
  requester app_id NOT NULL,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS suite_read_standing_grants_live_uq
  ON suite_read_standing_grants (identity_id, requester)
  WHERE revoked_at IS NULL;

CREATE INDEX IF NOT EXISTS suite_read_standing_grants_identity_idx ON suite_read_standing_grants (identity_id);

CREATE TABLE IF NOT EXISTS suite_sessions_ended (
  sid text PRIMARY KEY,
  ended_at timestamptz NOT NULL DEFAULT now()
);
