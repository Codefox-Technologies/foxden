-- Last answers for checks that have no result of their own, and failed attempts.
-- Never keep credentials, provider responses, mailbox contents or addresses here.
CREATE TABLE home_checks (
  id text PRIMARY KEY,
  started_at timestamptz,
  asked_at timestamptz,
  incomplete_at timestamptz,
  checked_at timestamptz,
  result text CHECK (result IN ('answered', 'failed', 'no_link', 'no_template'))
);

-- Completion survives later pauses, removals and temporary outages.
ALTER TABLE instance_settings ADD COLUMN finished_start_tracks text[] NOT NULL DEFAULT '{}';

-- A daily sign-in attempt records its own time even if a network is temporarily unreachable.
ALTER TABLE social_accounts ADD COLUMN last_verified_at timestamptz;
